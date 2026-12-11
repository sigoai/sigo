import { open, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { CONVERSATIONS_MAX_CONFIG_CHOICES, type ConversationConfigOption } from "../contract.ts";
import { parseJson } from "./agent-settings.ts";

// Codex's Model, Effort and Permissions for Chat (decision 0114). Models and their effort levels come from its model
// catalog (`models_cache.json`), in its own words; the current values from the newest settings record of its rollout:
// `thread_settings_applied`, which Codex writes as soon as `/model` or `/permissions` takes effect and again at each
// turn, or a turn's `turn_context`. A choice sent from Chat shows until a newer record says otherwise.

type Choice = ConversationConfigOption["choices"][number];

/** Codex's built-in permission profiles, by the id its rollout records, in the words of its own picker. */
const PROFILES: readonly Choice[] = [
  {
    value: ":read-only",
    name: "Read Only",
    description:
      "Codex can read files in the current workspace. Approval is required to edit files or access the internet.",
  },
  {
    value: ":workspace",
    name: "Default",
    description:
      "Codex can read and edit files in the current workspace, and run commands. Approval is required to access the internet or edit other files.",
  },
  {
    value: ":danger-full-access",
    name: "Full Access",
    description:
      "Codex can edit files outside this workspace and access the internet without asking for approval. Exercise caution when using.",
    danger: true,
  },
];

const catalogSchema = z.looseObject({
  models: z
    .array(
      z.looseObject({
        slug: z.string().regex(/^[\w.:-]{1,128}$/),
        display_name: z.string().min(1).max(128).optional(),
        description: z.string().max(300).optional(),
        visibility: z.string().optional(),
        priority: z.number().optional(),
        default_reasoning_level: z.string().min(1).max(32).optional(),
        supported_reasoning_levels: z
          .array(
            z.looseObject({
              effort: z.string().regex(/^\w{1,32}$/),
              description: z.string().max(300).optional(),
            }),
          )
          .max(20)
          .optional(),
      }),
    )
    .max(200),
});
type CatalogModel = z.infer<typeof catalogSchema>["models"][number];

const modelSchema = z.string().min(1).max(128).optional();
const effortSchema = z.string().min(1).max(32).nullish();
const profileSchema = z.looseObject({ id: z.string().min(1).max(128) }).nullish();
const settingsRecordSchema = z.union([
  z.looseObject({
    type: z.literal("turn_context"),
    payload: z.looseObject({
      model: modelSchema,
      effort: effortSchema,
      active_permission_profile: profileSchema,
    }),
  }),
  z.looseObject({
    type: z.literal("event_msg"),
    payload: z.looseObject({
      type: z.literal("thread_settings_applied"),
      thread_settings: z.looseObject({
        model: modelSchema,
        reasoning_effort: effortSchema,
        active_permission_profile: profileSchema,
      }),
    }),
  }),
]);

/** What Codex runs with by its newest settings record; each part can be unknown. */
export interface CodexCurrent {
  /** How many settings records the rollout holds so far: a newer record changes it. */
  readonly seen?: number | undefined;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly permissions?: string | undefined;
}

/** How much of a rollout is read at a time. */
const CHUNK_BYTES = 1024 * 1024;

/** Codex's home for a rollout it keeps under `<home>/sessions/` (or `archived_sessions/`); else `~/.codex`. */
export function codexHomeOf(transcriptPath: string): string {
  const at = /\/(?:archived_)?sessions\//.exec(transcriptPath)?.index;
  return at ? transcriptPath.slice(0, at) : join(homedir(), ".codex");
}

async function catalog(codexHome: string): Promise<readonly CatalogModel[]> {
  const text = await readFile(join(codexHome, "models_cache.json"), "utf8").catch(() => "");
  const parsed = catalogSchema.safeParse(parseJson(text));
  return parsed.success ? parsed.data.models : [];
}

function settingsOf(line: string, seen: number): CodexCurrent | undefined {
  if (!line.includes('"turn_context"') && !line.includes('"thread_settings_applied"')) return;
  const record = settingsRecordSchema.safeParse(parseJson(line));
  if (!record.success) return;
  const { data } = record;
  const fields =
    data.type === "turn_context"
      ? { ...data.payload, reasoning_effort: data.payload.effort }
      : data.payload.thread_settings;
  return {
    seen,
    model: fields.model,
    effort: fields.reasoning_effort ?? undefined,
    permissions: fields.active_permission_profile?.id,
  };
}

/**
 * Follows what Codex runs with through its rollout: the whole rollout the first time, then only what was added since,
 * as a long turn can leave its settings records megabytes back. A new rollout starts over; reads take turns.
 */
export function codexSettingsReader(): (transcriptPath: string) => Promise<CodexCurrent> {
  let path: string | undefined;
  let offset = 0;
  let current: CodexCurrent = {};
  async function read(transcriptPath: string): Promise<CodexCurrent> {
    if (transcriptPath !== path) [path, offset, current] = [transcriptPath, 0, {}];
    const handle = await open(transcriptPath, "r").catch(() => undefined);
    if (!handle) return current;
    try {
      const { size } = await handle.stat();
      if (size < offset) [offset, current] = [0, {}];
      let carried = Buffer.alloc(0);
      while (offset + carried.length < size) {
        const chunk = Buffer.alloc(Math.min(CHUNK_BYTES, size - offset - carried.length));
        await handle.read(chunk, 0, chunk.length, offset + carried.length);
        const bytes = Buffer.concat([carried, chunk]);
        // Only complete lines: a record still being written is read again next time.
        const end = bytes.lastIndexOf(0x0a) + 1;
        for (const line of bytes.subarray(0, end).toString("utf8").split("\n"))
          current = settingsOf(line, (current.seen ?? 0) + 1) ?? current;
        offset += end;
        carried = bytes.subarray(end);
      }
      return current;
    } finally {
      await handle.close();
    }
  }
  let turn: Promise<unknown> = Promise.resolve();
  return (transcriptPath) => {
    const next = turn.then(() => read(transcriptPath));
    turn = next.catch(() => undefined);
    return next;
  };
}

/** Codex's settings as Chat shows them; one whose current value is unknown is left out. */
export async function codexSettings(
  transcriptPath: string,
  current: CodexCurrent,
): Promise<ConversationConfigOption[]> {
  const models = await catalog(codexHomeOf(transcriptPath));
  const listed = models
    .filter((model) => model.visibility === "list")
    .toSorted((left, right) => (left.priority ?? 0) - (right.priority ?? 0))
    .slice(0, CONVERSATIONS_MAX_CONFIG_CHOICES);
  const options: ConversationConfigOption[] = [];
  const note = "For this session only";
  if (current.model && listed.length > 0) {
    options.push({
      id: "model",
      name: "Model",
      category: "model",
      value: current.model,
      note,
      choices: listed.map((model) => ({
        value: model.slug,
        name: model.display_name ?? model.slug,
        description: model.description || undefined,
      })),
    });
  }
  const levels = models.find((model) => model.slug === current.model)?.supported_reasoning_levels;
  if (current.effort && levels?.length) {
    options.push({
      id: "effort",
      name: "Effort",
      category: "thought_level",
      value: current.effort,
      note,
      choices: levels.map((level) => ({
        value: level.effort,
        name: level.effort,
        description: level.description || undefined,
      })),
    });
  }
  if (current.permissions) {
    options.push({
      id: "permissions",
      name: "Permissions",
      category: "mode",
      value: current.permissions,
      note,
      choices: [...PROFILES],
    });
  }
  return options;
}

/**
 * The command that applies a choice, as typed in Codex's input, and what Codex runs with once it takes it. A new model
 * keeps the current effort when it supports it, otherwise it takes the model's default.
 */
export async function codexSettingCommand(
  transcriptPath: string,
  current: CodexCurrent,
  configId: string,
  value: string,
): Promise<{ readonly command: string; readonly next: CodexCurrent } | undefined> {
  // shortcut: sends the profile id the rollout records (`:read-only`), which Codex 0.177's "Unknown permission profile"
  // check suggests it takes; not yet confirmed on a live session. If Codex refuses it, its picker stays in the terminal.
  if (configId === "permissions")
    return { command: `/permissions ${value}`, next: { ...current, permissions: value } };
  if (configId === "effort" && current.model) {
    return {
      command: `/model ${current.model} --reasoning=${value}`,
      next: { ...current, effort: value },
    };
  }
  if (configId !== "model") return undefined;
  const model = (await catalog(codexHomeOf(transcriptPath))).find((entry) => entry.slug === value);
  const keeps = model?.supported_reasoning_levels?.some((level) => level.effort === current.effort);
  const effort = keeps ? current.effort : model?.default_reasoning_level;
  return {
    command: effort ? `/model ${value} --reasoning=${effort}` : `/model ${value}`,
    next: { ...current, model: value, ...(effort && { effort }) },
  };
}

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import {
  CONVERSATIONS_MAX_CONFIG_CHOICES,
  type ConversationConfigOption,
} from "../../../contract.ts";
import { parseJson, settingsReader } from "../../agent-settings.ts";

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
        default_reasoning_level: z
          .string()
          .regex(/^\w{1,32}$/)
          .optional(),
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

/** Use the rollout's own home when known, otherwise the local Codex home. */
export function codexHomeOf(transcriptPath = ""): string {
  const at = /\/(?:archived_)?sessions\//.exec(transcriptPath)?.index;
  return at ? transcriptPath.slice(0, at) : process.env.CODEX_HOME || join(homedir(), ".codex");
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

const SANDBOX_PROFILES: Readonly<Record<string, string>> = {
  "read-only": ":read-only",
  "workspace-write": ":workspace",
  "danger-full-access": ":danger-full-access",
};

/**
 * What a new Codex session runs with before it records any settings: the model, effort and permissions in Codex's
 * `config.toml`, else the model's default effort and Codex's Default profile.
 */
export async function codexDefaults(transcriptPath?: string): Promise<CodexCurrent> {
  const codexHome = codexHomeOf(transcriptPath);
  const text = await readFile(join(codexHome, "config.toml"), "utf8").catch(() => "");
  // shortcut: reads plain top-level string keys only, not `profile` tables or launch flags; parse TOML if those matter.
  const top = text.split(/^\s*\[/m)[0] ?? "";
  const key = (name: string) =>
    new RegExp(`^${name}\\s*=\\s*"([\\w.:-]{1,128})"`, "m").exec(top)?.[1];
  const model = key("model");
  const sandbox = key("sandbox_mode");
  return {
    model,
    effort:
      key("model_reasoning_effort") ??
      (model &&
        (await catalog(codexHome)).find((entry) => entry.slug === model)?.default_reasoning_level),
    // Codex runs a trusted folder in its Default profile when the config names no sandbox.
    permissions: key("default_permissions") ?? (sandbox ? SANDBOX_PROFILES[sandbox] : ":workspace"),
  };
}

export function codexSettingsReader(): (transcriptPath: string) => Promise<CodexCurrent> {
  return settingsReader<CodexCurrent>(
    {},
    (line, current) => settingsOf(line, (current.seen ?? 0) + 1) ?? current,
  );
}

/** The catalog's models its picker lists, in its order. */
function listedModels(models: readonly CatalogModel[]): CatalogModel[] {
  return models
    .filter((model) => model.visibility === "list")
    .toSorted((left, right) => (left.priority ?? 0) - (right.priority ?? 0))
    .slice(0, CONVERSATIONS_MAX_CONFIG_CHOICES);
}

const modelChoice = (model: CatalogModel): Choice => ({
  value: model.slug,
  name: model.display_name ?? model.slug,
  description: model.description || undefined,
});

const levelChoices = (levels: CatalogModel["supported_reasoning_levels"] = []): Choice[] =>
  levels.map((level) => ({
    value: level.effort,
    name: level.effort,
    description: level.description || undefined,
  }));

/** The levels every listed model supports: what a model nothing names can take. */
const sharedLevels = (listed: readonly CatalogModel[]) =>
  listed[0]?.supported_reasoning_levels?.filter(({ effort }) =>
    listed.every((model) =>
      model.supported_reasoning_levels?.some((level) => level.effort === effort),
    ),
  );

/** Codex's listed models with their effort levels, for a coding plan Bot's settings (decision 0137). */
export async function codexChoices(codexHome: string = codexHomeOf()): Promise<{
  readonly models: readonly (Choice & { readonly efforts: readonly Choice[] })[];
  readonly efforts: readonly Choice[];
}> {
  const listed = listedModels(await catalog(codexHome));
  return {
    models: listed.map((model) => ({
      ...modelChoice(model),
      efforts: levelChoices(model.supported_reasoning_levels),
    })),
    efforts: levelChoices(sharedLevels(listed)),
  };
}

/** Before the first settings record, a value nothing names shows the selector's name. */
export async function codexSettings(
  transcriptPath: string | undefined,
  current: CodexCurrent,
): Promise<ConversationConfigOption[]> {
  const models = await catalog(codexHomeOf(transcriptPath));
  const listed = listedModels(models);
  const options: ConversationConfigOption[] = [];
  const note = "For this session only";
  const starting = current.seen === undefined;
  if ((starting || current.model) && listed.length > 0) {
    options.push({
      id: "model",
      name: "Model",
      category: "model",
      value: current.model ?? "Model",
      note,
      choices: listed.map(modelChoice),
    });
  }
  // Without a reported model, offer only levels supported by every listed model.
  const levels = current.model
    ? models.find((model) => model.slug === current.model)?.supported_reasoning_levels
    : sharedLevels(listed);
  if ((starting || current.effort) && levels?.length) {
    options.push({
      id: "effort",
      name: "Effort",
      category: "thought_level",
      value: current.effort ?? "Effort",
      note,
      choices: levelChoices(levels),
    });
  }
  if (starting || current.permissions) {
    options.push({
      id: "permissions",
      name: "Permissions",
      category: "mode",
      value: current.permissions ?? "Permissions",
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
  transcriptPath: string | undefined,
  current: CodexCurrent,
  configId: string,
  value: string,
): Promise<{ readonly command: string; readonly next: CodexCurrent } | undefined> {
  if (configId === "permissions")
    return { command: `/permissions ${value}`, next: { ...current, permissions: value } };
  if (configId === "effort") {
    return {
      command: `/model${current.model ? ` ${current.model}` : ""} --reasoning=${value}`,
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

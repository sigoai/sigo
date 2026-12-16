import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { z } from "zod";

import type { ConversationConfigOption } from "../../../contract.ts";
import { parseJson, settingsReader } from "../../agent-settings.ts";

// Claude Code's Model and Effort for Chat (decision 0114). The choices are the names `/model` and `/effort` take, in
// Claude Code's own words, plus the extra models it lists for the account in `.claude.json`; the current values come
// from its transcript: each reply's model and effort, and the confirmation `/model` and `/effort` write at once.

type Choice = ConversationConfigOption["choices"][number];

const MODELS: readonly Choice[] = [
  { value: "default", name: "Default", description: "Use the default model" },
  { value: "opus", name: "Opus", description: "Most capable for ambitious work" },
  { value: "sonnet", name: "Sonnet", description: "Most efficient for everyday tasks" },
  { value: "haiku", name: "Haiku", description: "Fastest for quick answers" },
];

const EFFORTS: readonly Choice[] = [
  {
    value: "low",
    name: "Low",
    description: "Quick, straightforward implementation with minimal overhead",
  },
  {
    value: "medium",
    name: "Medium",
    description: "Balanced approach with standard implementation and testing",
  },
  {
    value: "high",
    name: "High",
    description: "Comprehensive implementation with extensive testing and documentation",
  },
  { value: "xhigh", name: "Extra high", description: "Deeper reasoning than high, just below max" },
  { value: "max", name: "Max", description: "Maximum capability with deepest reasoning" },
];

const extraModelsSchema = z.looseObject({
  additionalModelOptionsCache: z
    .array(
      z.looseObject({
        value: z.string().min(1).max(256),
        label: z.string().min(1).max(256),
        description: z.string().max(300).optional(),
      }),
    )
    .max(50)
    .optional()
    .catch(undefined),
});

/** Where Claude Code keeps `.claude.json`: beside the default `~/.claude`, or inside `CLAUDE_CONFIG_DIR`. */
function claudeJsonPath(claudeHome: string): string {
  return basename(claudeHome) === ".claude"
    ? join(dirname(claudeHome), ".claude.json")
    : join(claudeHome, ".claude.json");
}

/** The extra models Claude Code lists for the account (Fable); none when the file is missing or unknown. */
async function extraModels(claudeHome: string): Promise<Choice[]> {
  const text = await readFile(claudeJsonPath(claudeHome), "utf8").catch(() => "");
  const extra = extraModelsSchema.safeParse(parseJson(text));
  const cached = extra.success ? (extra.data.additionalModelOptionsCache ?? []) : [];
  return cached.map(({ value, label, description }) => {
    // `Fable 5.2 · Most capable for...`: the menu names the model already.
    const said = description?.split(" · ").at(-1)?.trim();
    return { value, name: label, description: said || undefined };
  });
}

/** Claude Code's Model and Effort choices, for a coding plan Bot's settings (decision 0137). */
export async function claudeChoices(
  claudeHome: string,
): Promise<{ readonly models: Choice[]; readonly efforts: readonly Choice[] }> {
  return { models: [...MODELS, ...(await extraModels(claudeHome))], efforts: EFFORTS };
}

const recordSchema = z.looseObject({
  type: z.string(),
  isSidechain: z.boolean().optional(),
  effort: z.string().min(1).max(32).optional(),
  message: z
    .looseObject({ model: z.string().min(1).max(128).optional(), content: z.unknown() })
    .optional(),
});
const SET_MODEL = /^<local-command-stdout>Set model to `?([^`<\n]+?)`?(?: and saved\b|<|\n|$)/;
const SET_EFFORT = /^<local-command-stdout>Set effort level to (\w+)/;

/** `claude-opus-5-5` as Claude Code names it (`Opus 5.5`); any other text as it is. */
export function claudeModelLabel(model: string): string {
  const id = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(model);
  if (!id?.[1] || !id[2]) return model;
  const family = id[1].charAt(0).toUpperCase() + id[1].slice(1);
  return `${family} ${id[2]}${id[3] ? `.${id[3]}` : ""}`;
}

export interface ClaudeCurrent {
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
}

const effortSchema = z
  .string()
  .regex(/^\w{1,32}$/)
  .optional()
  .catch(undefined);
const savedSchema = z.looseObject({
  model: z.string().min(1).max(256).optional().catch(undefined),
  effortLevel: effortSchema,
  modelSettings: z
    .record(z.string().max(256), z.looseObject({ effortLevel: effortSchema }).catch({}))
    .optional()
    .catch(undefined),
});

/**
 * What Claude Code runs `model` with (by default the model `/model` saved, else its Default), and the effort it saved
 * for that model; nothing when it saved no settings.
 */
async function claudeSaved(claudeHome: string, model?: string): Promise<ClaudeCurrent> {
  // shortcut: user settings only, not project settings, ANTHROPIC_MODEL or --model; read those if Chat shows the wrong default.
  const text = await readFile(join(claudeHome, "settings.json"), "utf8").catch(() => undefined);
  if (text === undefined) return { model };
  const parsed = savedSchema.safeParse(parseJson(text));
  const saved = parsed.success ? parsed.data : {};
  const name = model ?? saved.model ?? "default";
  // Efforts are saved by model id (`claude-opus-5-5`); `/model` saves an alias (`opus`) and the record may say `Opus 5.5`.
  const said = name.replace(/\[\w+\]$/, "").toLowerCase();
  const efforts = new Set(
    Object.entries(saved.modelSettings ?? {}).flatMap(([id, setting]) => {
      const label = claudeModelLabel(id).toLowerCase();
      const named = id === said || label === said || label.split(" ")[0] === said;
      return named && setting.effortLevel ? [setting.effortLevel] : [];
    }),
  );
  return { model: name, effort: efforts.size === 1 ? [...efforts][0] : saved.effortLevel };
}

export function claudeSettingsReader(): (transcriptPath: string) => Promise<ClaudeCurrent> {
  return settingsReader<ClaudeCurrent>({}, (line, current) => {
    if (!line.includes('"type":"assistant"') && !line.includes("<local-command-stdout>Set "))
      return current;
    const record = recordSchema.safeParse(parseJson(line));
    if (!record.success || record.data.isSidechain) return current;
    const { type, message, effort } = record.data;
    if (type === "assistant") {
      // A synthetic reply, such as an interruption, does not name a model.
      return {
        model: message?.model && !message.model.startsWith("<") ? message.model : current.model,
        effort: effort ?? current.effort,
      };
    }
    if (type === "user" && typeof message?.content === "string") {
      return {
        model: SET_MODEL.exec(message.content)?.[1] ?? current.model,
        effort: SET_EFFORT.exec(message.content)?.[1] ?? current.effort,
      };
    }
    return current;
  });
}

/** Claude Code's settings as Chat shows them: what its record names, else what it saved for new sessions. */
export async function claudeSettings(
  claudeHome: string,
  recorded: ClaudeCurrent,
): Promise<ConversationConfigOption[]> {
  const saved =
    recorded.model && recorded.effort ? recorded : await claudeSaved(claudeHome, recorded.model);
  const current = { model: recorded.model ?? saved.model, effort: recorded.effort ?? saved.effort };
  const options: ConversationConfigOption[] = [];
  if (current.model) {
    const { models } = await claudeChoices(claudeHome);
    const label = claudeModelLabel(current.model);
    // `claude-opus-5-5` or `Opus 5.5` is the Opus choice; the default model cannot be told apart from the one it is.
    const said = `${current.model} ${label}`.toLowerCase();
    const chosen = models.find(
      (choice) => choice.value !== "default" && said.includes(choice.name.toLowerCase()),
    );
    options.push({
      id: "model",
      name: "Model",
      category: "model",
      // A model the menu does not list shows by its own name, with no choice checked.
      value: chosen?.value ?? label,
      ...(chosen && label !== chosen.name && { label }),
      note: "Claude Code also keeps this as its default for new sessions",
      more: { name: "More models in terminal", command: "model" },
      choices: models,
    });
  }
  if (current.effort) {
    options.push({
      id: "effort",
      name: "Effort",
      category: "thought_level",
      value: current.effort,
      note: "For this session only",
      choices: [...EFFORTS],
    });
  }
  return options;
}

/** The command that applies a choice, as typed in Claude Code's input. */
export function claudeSettingCommand(configId: string, value: string): string | undefined {
  if (configId === "model") return `/model ${value}`;
  if (configId === "effort") return `/effort ${value}`;
  return undefined;
}

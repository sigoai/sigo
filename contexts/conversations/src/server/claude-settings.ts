import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { z } from "zod";

import type { ConversationConfigOption } from "../contract.ts";
import { lastLines, parseJson } from "./agent-settings.ts";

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

/** The model and effort Claude Code runs with now, newest record first; either can be unknown. */
export async function claudeCurrent(
  transcriptPath: string,
): Promise<{ model?: string; effort?: string }> {
  let model: string | undefined;
  let effort: string | undefined;
  for (const line of await lastLines(transcriptPath)) {
    if (model && effort) break;
    // Only replies and the user's own records carry these; skip the rest unparsed.
    if (!line.includes('"type":"assistant"') && !line.includes("<local-command-stdout>Set "))
      continue;
    const record = recordSchema.safeParse(parseJson(line));
    if (!record.success || record.data.isSidechain) continue;
    const { type, message } = record.data;
    if (type === "assistant") {
      // `<synthetic>` stands for a reply Claude Code wrote itself, such as an interruption.
      if (!model && message?.model && !message.model.startsWith("<")) model = message.model;
      effort ??= record.data.effort;
    } else if (type === "user" && typeof message?.content === "string") {
      model ??= SET_MODEL.exec(message.content)?.[1];
      effort ??= SET_EFFORT.exec(message.content)?.[1];
    }
  }
  return { ...(model && { model }), ...(effort && { effort }) };
}

/** Claude Code's settings as Chat shows them, each once a reply or its command named the current value. */
export async function claudeSettings(
  claudeHome: string,
  transcriptPath: string,
): Promise<ConversationConfigOption[]> {
  const current = await claudeCurrent(transcriptPath);
  const options: ConversationConfigOption[] = [];
  if (current.model) {
    const models = [...MODELS, ...(await extraModels(claudeHome))];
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

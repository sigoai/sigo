import { homedir } from "node:os";
import { join } from "node:path";

import { claudeChoices, codexChoices } from "@sigo/conversations/server";
import { CODING_PLAN_DEFAULT_MODEL_ID, type CodingPlanChoices } from "@sigo/model-access/contract";

// `agy --help` (1.5.29) lists these for `--effort`. shortcut: Antigravity's models come only from a
// signed-in `agy models` call, so Bots offer its Default model only; list them if people ask.
const ANTIGRAVITY_EFFORTS = [
  { value: "none", name: "None" },
  { value: "low", name: "Low" },
  { value: "medium", name: "Medium" },
  { value: "high", name: "High" },
  { value: "xhigh", name: "Extra high" },
  { value: "max", name: "Max" },
];

/**
 * The Model and Thinking choices of each coding plan on this computer (decision 0137), read the way
 * Chat reads them: Claude Code's own names and account models, Codex's model catalog.
 */
export async function readCodingPlanChoices(
  claudeHome: string = join(homedir(), ".claude"),
): Promise<CodingPlanChoices[]> {
  const [claude, codex] = await Promise.all([claudeChoices(claudeHome), codexChoices()]);
  return [
    {
      codingPlan: "claude-code",
      models: claude.models.filter((model) => model.value !== CODING_PLAN_DEFAULT_MODEL_ID),
      efforts: claude.efforts,
    },
    { codingPlan: "codex", ...codex },
    { codingPlan: "antigravity", models: [], efforts: ANTIGRAVITY_EFFORTS },
  ];
}

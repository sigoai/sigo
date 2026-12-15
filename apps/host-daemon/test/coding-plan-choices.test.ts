import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { codingPlanChoicesSchema } from "@sigo/model-access/contract";
import { afterEach, expect, test, vi } from "vitest";

import { readCodingPlanChoices } from "../src/coding-plan-choices.ts";

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sigo-plan-choices-"));
  dirs.push(dir);
  return dir;
}

test("reads each coding plan's Model and Thinking choices the way Chat does (decision 0137)", async () => {
  const claudeHome = tempDir();
  writeFileSync(
    join(claudeHome, ".claude.json"),
    JSON.stringify({
      additionalModelOptionsCache: [{ value: "claude-fable-5-2[1m]", label: "Fable" }],
    }),
  );
  const codexHome = tempDir();
  vi.stubEnv("CODEX_HOME", codexHome);
  const level = (effort: string) => ({ effort, description: `${effort} effort` });
  writeFileSync(
    join(codexHome, "models_cache.json"),
    JSON.stringify({
      models: [
        {
          slug: "gpt-b",
          visibility: "list",
          priority: 2,
          supported_reasoning_levels: [level("low")],
        },
        { slug: "hidden", visibility: "hide", priority: 0 },
        {
          slug: "gpt-a",
          display_name: "GPT A",
          visibility: "list",
          priority: 1,
          supported_reasoning_levels: [level("low"), level("high")],
        },
      ],
    }),
  );

  const choices = await readCodingPlanChoices(claudeHome);

  for (const plan of choices) expect(codingPlanChoicesSchema.safeParse(plan).success).toBe(true);
  const [claude, codex, agy] = choices;
  // Default is Sigo's own first choice, so Claude Code's `default` is not listed again.
  expect(claude?.models.map((model) => model.value)).toEqual([
    "opus",
    "sonnet",
    "haiku",
    "claude-fable-5-2[1m]",
  ]);
  expect(claude?.efforts.map((effort) => effort.value)).toEqual([
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]);
  expect(codex?.models.map((model) => [model.name, model.efforts?.map((e) => e.value)])).toEqual([
    ["GPT A", ["low", "high"]],
    ["gpt-b", ["low"]],
  ]);
  // Codex's Default model takes the levels every listed model supports.
  expect(codex?.efforts.map((effort) => effort.value)).toEqual(["low"]);
  expect(agy).toMatchObject({ codingPlan: "antigravity", models: [] });
  expect(agy?.efforts.map((effort) => effort.value)).toEqual([
    "none",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]);
});

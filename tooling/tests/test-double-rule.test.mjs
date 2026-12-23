import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { expect, it } from "vitest";

import { testDoubleImportReason, testSwitchReason } from "../test-double-rule.mjs";

// ADR-0057: production code never assembles a scripted model.
const root = process.cwd();
const at = (path) => resolve(root, path);

it("rejects scripted model entries imported from production code and allows them in tests", () => {
  const production = [
    "apps/desktop/src/main.ts",
    "contexts/bots/src/contract.ts",
    "packages/sync-client/src/index.ts",
  ];
  const scripted = ["@sigo/daemon-protocol/testing", "@sigo/bots/testing"];
  for (const path of production) {
    for (const specifier of scripted) {
      expect(
        testDoubleImportReason(root, at(path), specifier),
        `${path}: ${specifier}`,
      ).toBeTruthy();
    }
  }
  for (const path of [
    "apps/desktop/test/fake-coding-plan.ts",
    "contexts/bots/src/bots.test.ts",
    "contexts/bots/src/testing/scripted-bot-responder.ts",
    "tooling/tests/fake-coding-agent.ts",
  ]) {
    for (const specifier of scripted) {
      expect(testDoubleImportReason(root, at(path), specifier), `${path}: ${specifier}`).toBeNull();
    }
  }
  expect(testDoubleImportReason(root, at(production[0]), "@sigo/bots/contract")).toBeNull();
});

it("rejects relative imports from production code into test support", () => {
  const contract = at("contexts/bots/src/contract.ts");
  expect(testDoubleImportReason(root, contract, "./testing/index.ts")).toBeTruthy();
  expect(testDoubleImportReason(root, contract, "./bots-table.test-support.ts")).toBeTruthy();
  expect(testDoubleImportReason(root, contract, "./contract/tasks.ts")).toBeNull();
  const testing = at("contexts/bots/src/testing/index.ts");
  expect(testDoubleImportReason(root, testing, "./scripted-bot-responder.ts")).toBeNull();
});

it("rejects scripted model factories named in production code", () => {
  const desktopMain = at("apps/desktop/src/main.ts");
  for (const name of ["createScriptedBotResponder", "createDefaultBotResponder"]) {
    expect(testSwitchReason(root, desktopMain, name), `production name ${name}`).toBeTruthy();
    expect(testSwitchReason(root, at("apps/desktop/test/bots-api.test.ts"), name)).toBeNull();
  }
  expect(testSwitchReason(root, desktopMain, "createBotConversationStore")).toBeNull();
});

it("fails lint when production code assembles a scripted model", () => {
  // Real path: oxlint reports file names relative to a resolved working directory.
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sigo-test-double-lint-"));
  try {
    const source = join(directory, "apps", "desktop", "src", "assembly.ts");
    mkdirSync(join(directory, "apps", "desktop", "src"), { recursive: true });
    writeFileSync(
      source,
      `
import { createScriptedBotResponder } from "@sigo/bots/testing";
export const responder = createScriptedBotResponder([]);
`,
    );
    const config = join(directory, "lint.json");
    writeFileSync(
      config,
      JSON.stringify({
        jsPlugins: [resolve("tooling/oxlint-plugin-sigo.mjs")],
        rules: { "sigo/no-test-doubles": "error" },
      }),
    );
    const result = spawnSync(
      resolve("node_modules/.bin/oxlint"),
      ["--config", config, "--format", "json", source],
      { cwd: directory, encoding: "utf8" },
    );
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 1, stderr: "" });
    const diagnostics = JSON.parse(result.stdout).diagnostics;
    // The import and the factory call.
    expect(diagnostics.filter(({ code }) => code === "sigo(no-test-doubles)")).toHaveLength(2);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { expect, it } from "vitest";

import { testDoubleImportReason, testSwitchReason } from "../test-double-rule.mjs";

// ADR-0057: production code never assembles a scripted model or reads a test-only switch.
const root = process.cwd();
const at = (path) => resolve(root, path);

it("rejects scripted model entries imported from production code and allows them in tests", () => {
  const production = [
    "apps/host-daemon/src/daemon.ts",
    "contexts/bots/src/application/bot-service.ts",
    "packages/pi-brain-adapter/src/adapter.ts",
  ];
  const scripted = [
    "@sigo/pi-brain-adapter/testing",
    "@sigo/bots/testing",
    "@earendil-works/pi-ai/providers/faux",
  ];
  for (const path of production) {
    for (const specifier of scripted) {
      expect(
        testDoubleImportReason(root, at(path), specifier),
        `${path}: ${specifier}`,
      ).toBeTruthy();
    }
  }
  for (const path of [
    "apps/host-daemon/test/fake-coding-plan.ts",
    "contexts/bots/src/bots.test.ts",
    "packages/pi-brain-adapter/src/testing/faux-provider.ts",
    "tooling/tests/fake-coding-agent.ts",
  ]) {
    for (const specifier of scripted) {
      expect(testDoubleImportReason(root, at(path), specifier), `${path}: ${specifier}`).toBeNull();
    }
  }
  expect(testDoubleImportReason(root, at(production[0]), "@sigo/pi-brain-adapter")).toBeNull();
});

it("rejects relative imports from production code into test support", () => {
  const adapter = at("packages/pi-brain-adapter/src/adapter.ts");
  expect(testDoubleImportReason(root, adapter, "./testing/faux-provider.ts")).toBeTruthy();
  expect(testDoubleImportReason(root, adapter, "./testing/index.ts")).toBeTruthy();
  const store = at("contexts/model-access/src/infrastructure/model-access-store.ts");
  expect(testDoubleImportReason(root, store, "./bots-table-stub.test-support.ts")).toBeTruthy();
  expect(testDoubleImportReason(root, adapter, "./brain-provider-registry.ts")).toBeNull();
  const testing = at("packages/pi-brain-adapter/src/testing/index.ts");
  expect(testDoubleImportReason(root, testing, "./faux-provider.ts")).toBeNull();
});

it("rejects scripted model factories and test-only switches named in production code", () => {
  const daemon = at("apps/host-daemon/src/daemon.ts");
  for (const name of [
    "createFauxBrainProvider",
    "registerFauxProvider",
    "createScriptedBotResponder",
    "createDefaultBotResponder",
    "botBrainProvider",
    "explicitTestProvider",
    "hasLiveCliSubprocess",
    "sendWithoutModel",
  ]) {
    expect(testSwitchReason(root, daemon, name), `production name ${name}`).toBeTruthy();
    expect(testSwitchReason(root, at("apps/host-daemon/test/bots-api.test.ts"), name)).toBeNull();
  }
  expect(testSwitchReason(root, daemon, "createBrainProviderRegistry")).toBeNull();
});

it("fails lint when production code assembles the faux provider", () => {
  // Real path: oxlint reports file names relative to a resolved working directory.
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sigo-test-double-lint-"));
  try {
    const source = join(directory, "apps", "host-daemon", "src", "assembly.ts");
    mkdirSync(join(directory, "apps", "host-daemon", "src"), { recursive: true });
    writeFileSync(
      source,
      `
import { createFauxBrainProvider } from "@sigo/pi-brain-adapter/testing";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
export const provider = createFauxBrainProvider();
export const options = { sendWithoutModel: true, raw: fauxProvider };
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
    // Two imports, the factory call, and the switch property.
    expect(diagnostics.filter(({ code }) => code === "sigo(no-test-doubles)")).toHaveLength(4);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

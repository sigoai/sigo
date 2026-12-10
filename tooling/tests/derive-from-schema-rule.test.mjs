import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { expect, it } from "vitest";

const root = process.cwd();
const oxlintBin = resolve(root, "node_modules/.bin/oxlint");
const pluginPath = resolve(root, "tooling/oxlint-plugin-sigo.mjs");

function lintFixture(files, targets = ["apps", "contexts"]) {
  const workdir = mkdtempSync(join(tmpdir(), "sigo-derive-schema-"));
  try {
    for (const [relPath, source] of Object.entries(files)) {
      const fullPath = join(workdir, relPath);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, source);
    }
    const configPath = join(workdir, "oxlintrc.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        plugins: [],
        categories: {},
        jsPlugins: [pluginPath],
        options: { reportUnusedDisableDirectives: "error" },
        rules: { "sigo/derive-from-schema": "error" },
      }),
    );
    const result = spawnSync(oxlintBin, ["-c", configPath, "--format", "json", ...targets], {
      cwd: workdir,
      encoding: "utf8",
    });
    expect(result.stderr).toBe("");
    const parsed = JSON.parse(result.stdout);
    return parsed.diagnostics
      .filter((d) => d.code === "sigo(derive-from-schema)")
      .map((d) => ({
        file: d.filename.split("\\").join("/"),
        message: d.message,
      }));
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

it("reports a string literal union that exactly matches an exported contract z.enum", () => {
  const diagnostics = lintFixture({
    "contexts/example/package.json": JSON.stringify({ name: "@sigo/example" }),
    "contexts/example/src/contract.ts": `
import { z } from "zod";
export const roleSchema = z.enum(["owner", "member", "guest"]);
`,
    "apps/web/src/role.ts": `
type RoleCopy = "owner" | "member" | "guest";
export const role: RoleCopy = "owner";
`,
  });

  expect(diagnostics).toEqual([
    {
      file: "apps/web/src/role.ts",
      message: expect.stringContaining("z.infer<typeof roleSchema>"),
    },
  ]);
  expect(diagnostics[0]?.message).toContain("@sigo/example/contract");
});

it("reports a subset union and suggests Extract or Exclude", () => {
  const diagnostics = lintFixture({
    "contexts/example/package.json": JSON.stringify({ name: "@sigo/example" }),
    "contexts/example/src/contract.ts": `
import { z } from "zod";
export const roleSchema = z.enum(["owner", "member", "guest"]);
`,
    "contexts/example/src/application/access.ts": `
type PrivilegedRole = "owner" | "member";
export const role: PrivilegedRole = "owner";
`,
  });

  expect(diagnostics).toEqual([
    {
      file: "contexts/example/src/application/access.ts",
      message: expect.stringContaining("Extract"),
    },
  ]);
  expect(diagnostics[0]?.message).toContain("Exclude");
  expect(diagnostics[0]?.message).toContain("roleSchema");
  expect(diagnostics[0]?.message).toContain("@sigo/example/contract");
});

it("discovers z.enum schemas using const array identifiers and contract re-exports", () => {
  const diagnostics = lintFixture({
    "contexts/example/package.json": JSON.stringify({ name: "@sigo/example" }),
    "contexts/example/src/contract/constants.ts": `
export const DRIVER_IDS = ["claude", "codex", "opencode"] as const;
`,
    "contexts/example/src/contract/schemas.ts": `
import { z } from "zod";
import { DRIVER_IDS } from "./constants.ts";
const LOCAL_STATES = ["queued", "running", "done"] as const;
export const driverSchema = z.enum(DRIVER_IDS);
export const taskStateSchema = z.enum(LOCAL_STATES);
`,
    "contexts/example/src/stream-contract.ts": `
import { z } from "zod";
export const streamModeSchema = z.enum(["live", "paused", "finished"]);
`,
    "contexts/example/src/contract.ts": `
export { driverSchema, taskStateSchema as exportedTaskStateSchema } from "./contract/schemas.ts";
export * from "./stream-contract.ts";
`,
    "apps/web/src/usage.ts": `
type DriverCopy = "claude" | "codex" | "opencode";
type ActiveTaskState = "queued" | "running";
type StreamCopy = "live" | "paused" | "finished";
export const sample: [DriverCopy, ActiveTaskState, StreamCopy] = ["claude", "queued", "live"];
`,
  });

  expect(diagnostics).toHaveLength(3);
  expect(diagnostics.map((d) => d.message)).toEqual([
    expect.stringContaining("z.infer<typeof driverSchema>"),
    expect.stringContaining("exportedTaskStateSchema"),
    expect.stringContaining("z.infer<typeof streamModeSchema>"),
  ]);
});

it("handles trailing commas in multiline z.enum calls", () => {
  const diagnostics = lintFixture({
    "contexts/example/package.json": JSON.stringify({ name: "@sigo/example" }),
    "contexts/example/src/contract.ts": `
import { z } from "zod";
export const REASONS = ["timeout", "failed"] as const;
export const reasonSchema = z.enum(
  REASONS,
);
export const modeSchema = z.enum(
  ["check", "open"],
);
`,
    "apps/web/src/multiline.ts": `
type ReasonCopy = "timeout" | "failed";
type ModeCopy = "check" | "open";
export const pair: [ReasonCopy, ModeCopy] = ["timeout", "check"];
`,
  });

  expect(diagnostics).toHaveLength(2);
  expect(diagnostics.map((d) => d.message)).toEqual([
    expect.stringContaining("reasonSchema"),
    expect.stringContaining("modeSchema"),
  ]);
});

it("allows unrelated unions, supersets, mixed unions, single literals, derived types, contract modules, and packages", () => {
  const diagnostics = lintFixture(
    {
      "contexts/example/package.json": JSON.stringify({ name: "@sigo/example" }),
      "contexts/example/src/contract.ts": `
import { z } from "zod";
export const roleSchema = z.enum(["owner", "member", "guest"]);
export type Role = "owner" | "member" | "guest";
`,
      "contexts/example/src/contract/types.ts": `
export type InternalRole = "owner" | "member";
`,
      "contexts/example/src/extra-contract.ts": `
export type ExtraRole = "owner" | "member" | "guest";
`,
      "apps/web/src/allowed.ts": `
type Unrelated = "alpha" | "beta";
type Superset = "owner" | "member" | "guest" | "admin";
type Mixed = "owner" | "member" | number;
type Single = "owner";
type Role = import("@sigo/example/contract").Role;
type DerivedSubset = Extract<Role, "owner" | "member">;
export const values: [Unrelated, Superset, Mixed, Single, DerivedSubset] = [
  "alpha",
  "admin",
  1,
  "owner",
  "owner",
];
`,
      "packages/shared/src/role.ts": `
export type SharedRole = "owner" | "member" | "guest";
`,
    },
    ["apps", "contexts", "packages"],
  );

  expect(diagnostics).toEqual([]);
});

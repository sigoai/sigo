import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";

import { expect, onTestFinished, test } from "vitest";

const repoRoot = process.cwd();
const vitestBin = resolve(repoRoot, "node_modules/.bin/vitest");

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

test("dependent tests read edited context source without building", () => {
  const scratch = mkdtempSync(join(tmpdir(), "sigo-source-resolution-"));
  onTestFinished(() => rmSync(scratch, { recursive: true, force: true }));

  const contextDir = join(scratch, "contexts", "layout");
  const consumerDir = join(scratch, "consumer");
  mkdirSync(join(contextDir, "src"), { recursive: true });
  mkdirSync(join(contextDir, "dist"), { recursive: true });
  mkdirSync(join(consumerDir, "src"), { recursive: true });
  mkdirSync(join(consumerDir, "node_modules", "@sigo"), { recursive: true });

  // Copy the real workspace manifest and a real Vitest project config so this test exercises repo configuration.
  copyFileSync(resolve(repoRoot, "contexts/layout/package.json"), join(contextDir, "package.json"));
  copyFileSync(
    resolve(repoRoot, "tooling/dev/vitest.config.ts"),
    join(consumerDir, "vitest.config.ts"),
  );
  writeFileSync(
    join(consumerDir, "package.json"),
    JSON.stringify({ name: "source-resolution-consumer", type: "module" }),
  );
  symlinkSync(contextDir, join(consumerDir, "node_modules", "@sigo", "layout"), "dir");
  symlinkSync(
    resolve(repoRoot, "node_modules", "vitest"),
    join(consumerDir, "node_modules", "vitest"),
    "dir",
  );

  // Stale dist export stays untouched across both runs.
  writeFileSync(join(contextDir, "dist", "contract.js"), 'export const SENTINEL = "stale-dist";\n');
  writeFileSync(
    join(contextDir, "src", "contract.ts"),
    'export const SENTINEL: string = "source-v1";\n',
  );
  writeFileSync(
    join(consumerDir, "src", "reads-source.test.ts"),
    [
      'import { expect, test } from "vitest";',
      'import { SENTINEL } from "@sigo/layout/contract";',
      "",
      'test("reads live source constant", () => {',
      '  expect(SENTINEL).toBe(process.env["EXPECTED_SENTINEL"]);',
      "});",
      "",
    ].join("\n"),
  );

  const runDependentTest = (expected) =>
    spawnSync(vitestBin, ["run"], {
      cwd: consumerDir,
      encoding: "utf8",
      env: { ...process.env, EXPECTED_SENTINEL: expected },
    });

  const first = runDependentTest("source-v1");
  expect(first.status, `${first.stdout}\n${first.stderr}`).toBe(0);

  // Modify the context source constant without rebuilding dist, then rerun the dependent test.
  writeFileSync(
    join(contextDir, "src", "contract.ts"),
    'export const SENTINEL: string = "source-v2";\n',
  );

  const second = runDependentTest("source-v2");
  expect(second.status, `${second.stdout}\n${second.stderr}`).toBe(0);
}, 30_000);

test("workspace library exports declare source conditions alongside dist import", () => {
  const packageDirs = [
    ...readdirSync(resolve(repoRoot, "contexts"))
      .sort()
      .map((name) => join("contexts", name)),
    ...readdirSync(resolve(repoRoot, "packages"))
      .sort()
      .map((name) => join("packages", name)),
    "apps/host-daemon",
  ];

  const missing = [];
  for (const relDir of packageDirs) {
    const manifestPath = resolve(repoRoot, relDir, "package.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = readJson(manifestPath);
    for (const [subpath, target] of Object.entries(manifest.exports ?? {})) {
      if (typeof target === "string") {
        // Non-JS assets (e.g. CSS, Wasm) remain string exports; JS dist entries must use conditional exports.
        if (target.endsWith(".js")) {
          missing.push(`${relDir} export "${subpath}" is plain string "${target}"`);
        }
        continue;
      }
      if (typeof target !== "object" || target === null) {
        missing.push(`${relDir} export "${subpath}" has invalid target`);
        continue;
      }
      const sourceTarget = target["@sigo/source"];
      if (typeof sourceTarget !== "string" || !sourceTarget.startsWith("./src/")) {
        missing.push(`${relDir} export "${subpath}" is missing "./src/..." @sigo/source condition`);
      } else if (!existsSync(resolve(repoRoot, relDir, sourceTarget))) {
        missing.push(`${relDir} export "${subpath}" source file missing: ${sourceTarget}`);
      }
      if (typeof target.types !== "string" || target.types !== sourceTarget) {
        missing.push(`${relDir} export "${subpath}" types condition must match @sigo/source`);
      }
      if (typeof target.import !== "string" || !target.import.startsWith("./dist/")) {
        missing.push(`${relDir} export "${subpath}" is missing "./dist/..." import condition`);
      }
    }
  }
  expect(missing).toEqual([]);
});

test("TypeScript and Vitest configs enable the @sigo/source condition", () => {
  const baseTsconfig = readJson(resolve(repoRoot, "tooling/typescript-config/base.json"));
  expect(baseTsconfig.compilerOptions?.customConditions).toContain("@sigo/source");

  const mobileTsconfig = readJson(resolve(repoRoot, "apps/mobile/tsconfig.json"));
  expect(mobileTsconfig.compilerOptions?.customConditions).toContain("@sigo/source");
  expect(mobileTsconfig.compilerOptions?.customConditions).toContain("react-native");

  const rootVitestText = readFileSync(resolve(repoRoot, "vitest.config.ts"), "utf8");
  const projectConfigs = [...rootVitestText.matchAll(/"([^"]+vitest\.config\.ts)"/g)].map(
    (match) => match[1],
  );
  expect(projectConfigs.length).toBeGreaterThan(0);

  const missingVitestCondition = [];
  for (const relConfig of projectConfigs) {
    const text = readFileSync(resolve(repoRoot, relConfig), "utf8");
    const hasClient = /resolve:\s*\{[^}]*conditions:\s*\[[^\]]*["']@sigo\/source["']/.test(text);
    const hasSsr = /ssr:\s*\{[\s\S]*?conditions:\s*\[[^\]]*["']@sigo\/source["']/.test(text);
    if (!hasClient || !hasSsr) {
      missingVitestCondition.push(relConfig);
    }
  }
  expect(missingVitestCondition).toEqual([]);
  // Root inline projects (tooling, artifacts) must each set client and SSR @sigo/source conditions.
  expect(
    rootVitestText.match(/externalConditions:\s*\[[^\]]*["']@sigo\/source["']/g)?.length ?? 0,
  ).toBe(2);
});

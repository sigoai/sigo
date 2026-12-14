import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import { resolveToolBin } from "./diagnostic-runner.mjs";

test("the repository linter enforces TypeScript file-length limits", () => {
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
  const fixturesRoot = mkdtempSync(join(tmpdir(), "sigo-file-length-"));
  const fixtures = {
    "source.ts": 400,
    "over-limit.ts": 401,
    "suite.test.ts": 800,
    "test/over-limit.ts": 801,
    "apps/mobile/src/platform/theme/palette.generated.ts": 801,
  };

  try {
    copyFileSync(join(repoRoot, ".oxlintrc.json"), join(fixturesRoot, ".oxlintrc.json"));
    symlinkSync(join(repoRoot, "node_modules"), join(fixturesRoot, "node_modules"), "junction");
    symlinkSync(join(repoRoot, "tooling"), join(fixturesRoot, "tooling"), "junction");
    for (const [name, lines] of Object.entries(fixtures)) {
      const path = join(fixturesRoot, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        path,
        `export const values = [\n${"  1,\n".repeat(lines - 2)}];\n\n// Comment.\n`,
      );
    }

    const result = spawnSync(
      resolveToolBin(repoRoot, "oxlint"),
      ["--format", "unix", ...Object.keys(fixtures)],
      { cwd: fixturesRoot, encoding: "utf8" },
    );

    expect(result.error).toBeUndefined();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(1);
    const diagnostics = result.stdout.split("\n").filter((line) => line.includes("[Error/"));
    expect(diagnostics.sort()).toEqual([
      expect.stringMatching(/^over-limit\.ts:.*File has too many lines \(401\).*max-lines/),
      expect.stringMatching(/^test\/over-limit\.ts:.*File has too many lines \(801\).*max-lines/),
    ]);
  } finally {
    rmSync(fixturesRoot, { recursive: true, force: true });
  }
});

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { expect, it } from "vitest";

const root = process.cwd();
const oxlintBin = resolve(root, "node_modules/.bin/oxlint");
const pluginPath = resolve(root, "tooling/oxlint-plugin-sigo.mjs");

function lintFixture(files) {
  const workdir = mkdtempSync(join(tmpdir(), "sigo-sqlite-reader-"));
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
        rules: { "sigo/sqlite-reader": "error" },
      }),
    );
    const result = spawnSync(oxlintBin, ["-c", configPath, "--format", "json", "apps"], {
      cwd: workdir,
      encoding: "utf8",
    });
    expect(result.stderr).toBe("");
    return JSON.parse(result.stdout)
      .diagnostics.filter((d) => d.code === "sigo(sqlite-reader)")
      .map((d) => d.filename.split("\\").join("/"));
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

const readOnly =
  'import { DatabaseSync } from "node:sqlite";\nnew DatabaseSync("a.sqlite", { readOnly: true });\n';

it("rejects read-only SQLite opens in production code", () => {
  expect(lintFixture({ "apps/demo/src/store.ts": readOnly })).toEqual(["apps/demo/src/store.ts"]);
});

it("allows writers, explicit false, and tests", () => {
  expect(
    lintFixture({
      "apps/demo/src/writer.ts":
        'import { DatabaseSync } from "node:sqlite";\nnew DatabaseSync("a.sqlite");\nnew DatabaseSync("b.sqlite", { readOnly: false, timeout: 5 });\n',
      "apps/demo/test/fixture.test.ts": readOnly,
    }),
  ).toEqual([]);
});

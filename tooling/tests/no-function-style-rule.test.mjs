import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { expect, it } from "vitest";

const root = process.cwd();
const oxlintBin = resolve(root, "node_modules/.bin/oxlint");
const pluginPath = resolve(root, "tooling/oxlint-plugin-sigo.mjs");

function lintFixture(files) {
  const workdir = mkdtempSync(join(tmpdir(), "sigo-no-function-style-"));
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
        rules: { "sigo/no-function-style": "error" },
      }),
    );
    const result = spawnSync(oxlintBin, ["-c", configPath, "--format", "json", "apps"], {
      cwd: workdir,
      encoding: "utf8",
    });
    expect(result.stderr).toBe("");
    return JSON.parse(result.stdout)
      .diagnostics.filter((d) => d.code === "sigo(no-function-style)")
      .map((d) => d.filename.split("\\").join("/"));
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

const functionStyle =
  'import { Pressable } from "react-native";\nexport const A = () => <Pressable style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1 }]} />;\n';

it("rejects a function style in the mobile app", () => {
  expect(lintFixture({ "apps/mobile/src/account/row.tsx": functionStyle })).toEqual([
    "apps/mobile/src/account/row.tsx",
  ]);
});

it("allows plain styles, other function props, tests, and other apps", () => {
  expect(
    lintFixture({
      "apps/mobile/src/account/good.tsx":
        'import { Pressable } from "react-native";\nexport const A = () => <Pressable className="active:opacity-60" style={[{ padding: 4 }]} onPress={() => undefined} />;\n',
      "apps/mobile/src/account/row.test.tsx": functionStyle,
      "apps/web/src/features/row.tsx": functionStyle,
    }),
  ).toEqual([]);
});

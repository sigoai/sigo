import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { expect, it } from "vitest";

const root = process.cwd();
const oxlintBin = resolve(root, "node_modules/.bin/oxlint");
const pluginPath = resolve(root, "tooling/oxlint-plugin-sigo.mjs");

function lintFixture(files) {
  const workdir = mkdtempSync(join(tmpdir(), "sigo-plain-spread-"));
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
        rules: { "sigo/plain-spread": "error" },
      }),
    );
    const result = spawnSync(oxlintBin, ["-c", configPath, "--format", "json", "apps"], {
      cwd: workdir,
      encoding: "utf8",
    });
    expect(result.stderr).toBe("");
    return JSON.parse(result.stdout)
      .diagnostics.filter((d) => d.code === "sigo(plain-spread)")
      .map((d) => d.filename.split("\\").join("/"));
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

const computedSpread =
  "export const A = (props) => <Row {...(props.tooltip !== undefined && { tooltip: props.tooltip })} />;\n";

it("rejects a computed spread in a shared Desktop control", () => {
  expect(
    lintFixture({
      "apps/desktop/src/ui/Row.tsx": computedSpread,
      "apps/desktop/src/ui/Card.tsx": "export const A = (props) => <Row {...props.inner} />;\n",
    }).toSorted(),
  ).toEqual(["apps/desktop/src/ui/Card.tsx", "apps/desktop/src/ui/Row.tsx"]);
});

it("allows a plain name, fixtures, screens, and other apps", () => {
  expect(
    lintFixture({
      "apps/desktop/src/ui/Good.tsx":
        'import { split } from "nsh";\nexport function A(props) {\n  const [passed] = split(props, ["tooltip"]);\n  return <Row {...passed} />;\n}\n',
      "apps/desktop/src/ui/Row.fixture.tsx": computedSpread,
      "apps/desktop/src/settings/Page.tsx": computedSpread,
      "apps/web/src/ui/row.tsx": computedSpread,
    }),
  ).toEqual([]);
});

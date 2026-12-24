import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";

import { afterEach, beforeEach, expect, test } from "vitest";

import { ENGINE_MARKER } from "../../apps/desktop/scripts/check-no-web-workbench.mjs";

const script = "apps/desktop/scripts/check-no-web-workbench.mjs";
const web = "Contents/Resources/web-dist";
let app;

function write(path, content) {
  const file = join(app, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function check() {
  const { status, stderr } = spawnSync(process.execPath, [script, app], { encoding: "utf8" });
  return { status, stderr };
}

beforeEach(() => {
  app = mkdtempSync(join(tmpdir(), "sigo-desktop-package-"));
  write("Contents/MacOS/Sigo", Buffer.from([0xcf, 0xfa, 0xed, 0xfe]));
  write("Contents/Resources/empty", "");
  write(`${web}/index.html`, "<!doctype html>");
  write(`${web}/assets/settings.js`, "export const settings = 1;");
  write(
    `${web}/.vite/manifest.json`,
    JSON.stringify({ "src/features/settings/page.tsx": { file: "assets/settings.js" } }),
  );
});

afterEach(() => rmSync(app, { recursive: true, force: true }));

test("accepts a Desktop package without the Web workbench", () => {
  expect(check()).toEqual({ status: 0, stderr: "" });
});

test.each([
  ["a wasm file", `${web}/assets/engine.wasm`, "", "engine.wasm: wasm module"],
  [
    "a wasm module under another name, anywhere in the app",
    "Contents/Resources/data.bin",
    Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]),
    "data.bin: wasm module",
  ],
  [
    "a bundled engine loader",
    `${web}/assets/index-a1.js`,
    `throw Error("${ENGINE_MARKER}")`,
    "index-a1.js: Web terminal engine",
  ],
  [
    "a workbench chunk",
    `${web}/.vite/manifest.json`,
    JSON.stringify({ "src/features/workbench/page.tsx": { file: "assets/page.js" } }),
    "manifest.json: chunk src/features/workbench/page.tsx",
  ],
])("rejects %s", (_name, path, content, reason) => {
  write(path, content);
  const { status, stderr } = check();
  expect(status).toBe(1);
  expect(stderr).toContain(reason);
});

test("looks for a message that the engine loader really contains", () => {
  expect(readFileSync("packages/terminal-engine/src/bindings.ts", "utf8")).toContain(ENGINE_MARKER);
});

test("packaging and bundle verification run the check", () => {
  for (const file of ["package-nsh-mac.sh", "verify-nsh-bundle.sh"])
    expect(readFileSync(`apps/desktop/scripts/${file}`, "utf8")).toMatch(
      /^\s*node .*check-no-web-workbench\.mjs"/m,
    );
  expect(readFileSync("apps/desktop/scripts/nsh-cli.mjs", "utf8")).toContain(
    "assertNoWebWorkbench(appBundle);",
  );
});

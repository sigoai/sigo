import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { afterEach, expect, test } from "vitest";

import { FONTS_DIR } from "./render-fonts.ts";
import { designStatus } from "./status.ts";

// `design status --json` feeds the canvasSync and designRender items of `pnpm harness status`.
const CLI = join(dirname(fileURLToPath(import.meta.url)), "cli.ts");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "design-status-"));
  dirs.push(dir);
  return dir;
}

function write(root: string, path: string, content: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

const present = () => Promise.resolve(process.execPath);

test("canvas status lists board files changed since the recorded canvas version", async () => {
  const root = tempDir();
  write(root, "docs/design/A.dc.html", "<x-dc></x-dc>");
  write(root, "docs/design/canvas.json", "{}");
  write(
    root,
    "docs/design/canvas-sync.json",
    JSON.stringify({ version: "v-7", files: { "Gone.dc.html": "sha256:0123456789abcdef" } }),
  );

  const status = await designStatus(root, { canvasConfigured: true, resolveChromium: present });

  expect(status.canvas).toEqual({
    ok: true,
    version: "v-7",
    changed: ["A.dc.html", "canvas.json"],
    removed: ["Gone.dc.html"],
    canvasConfigured: true,
  });
});

test("canvas status reports an unreadable record instead of throwing", async () => {
  const root = tempDir();
  write(root, "docs/design/canvas-sync.json", JSON.stringify({ files: {} }));

  const status = await designStatus(root, { canvasConfigured: false, resolveChromium: present });

  expect(status.canvas).toEqual({ ok: false, error: expect.stringMatching(/version/) });
});

test("render readiness checks the Chromium binary and every bundled font file", async () => {
  const root = tempDir();
  const ready = await designStatus(root, { canvasConfigured: false, resolveChromium: present });
  expect(ready.render.chromium).toEqual({ available: true, detail: process.execPath });
  expect(ready.render.fonts.available).toBe(true);
  expect(ready.render.fonts.detail).toMatch(
    /^\d+ bundled font file\(s\) in tooling\/design\/fonts$/,
  );

  const fontsDir = join(tempDir(), "fonts");
  cpSync(FONTS_DIR, fontsDir, { recursive: true });
  rmSync(join(fontsDir, "inter-latin-wght-normal.woff2"));
  const missing = await designStatus(root, {
    canvasConfigured: false,
    fontsDir,
    resolveChromium: () => Promise.resolve(join(root, "no-chrome")),
  });
  expect(missing.render.chromium).toEqual({
    available: false,
    detail: `Chromium binary not found at ${join(root, "no-chrome")}`,
  });
  expect(missing.render.fonts).toEqual({
    available: false,
    detail: "Missing bundled font file(s): inter-latin-wght-normal.woff2",
  });

  const broken = await designStatus(root, {
    canvasConfigured: false,
    fontsDir: tempDir(),
    resolveChromium: () => Promise.reject(new Error("cannot resolve @playwright/test")),
  });
  expect(broken.render.chromium.detail).toMatch(/cannot resolve @playwright\/test/);
  expect(broken.render.fonts.available).toBe(false);
  expect(broken.render.fonts.detail).toMatch(/fonts\.json/);
});

test("design status --json prints the status and reads SIGO_DESIGN_CANVAS_URL without echoing it", () => {
  const root = tempDir();
  write(root, "docs/design/canvas-sync.json", JSON.stringify({ version: null, files: {} }));
  const run = (canvasUrl: string | undefined) => {
    const { SIGO_DESIGN_CANVAS_URL: _inherited, ...inherited } = process.env;
    const env: NodeJS.ProcessEnv = {
      ...inherited,
      PLAYWRIGHT_BROWSERS_PATH: join(root, "browsers"),
      ...(canvasUrl === undefined ? {} : { SIGO_DESIGN_CANVAS_URL: canvasUrl }),
    };
    return spawnSync(process.execPath, [CLI, "status", "--json", "--root", root], {
      encoding: "utf8",
      env,
    });
  };

  const unset = run(undefined);
  expect(unset.status).toBe(0);
  const parsed: unknown = JSON.parse(unset.stdout);
  expect(parsed).toMatchObject({
    canvas: { ok: true, version: null, changed: [], removed: [], canvasConfigured: false },
    render: { chromium: { available: false }, fonts: { available: true } },
  });

  const set = run("https://canvas.example/artifact/fixture");
  expect(set.status).toBe(0);
  expect(set.stdout).toContain('"canvasConfigured":true');
  expect(set.stdout).not.toContain("canvas.example");
});

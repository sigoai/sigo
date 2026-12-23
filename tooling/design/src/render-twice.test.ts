import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";
import { afterEach, describe, expect, test } from "vitest";

import { readBoards } from "./boards.ts";
import { readManifest } from "./manifest.ts";
import { HostFontError, renderShots, type RenderTarget } from "./render-shots.ts";
import { renderTwice } from "./render-twice.ts";
import { renderStates } from "./shots.ts";

// These cases drive headless Chromium. CI's ordinary unit lane installs no browsers, so they only run where Chromium exists
// (local `pnpm check`, the Playwright image).
const hasChromium = existsSync(chromium.executablePath());
const REPO = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const CLI = join(REPO, "tooling/design/src/cli.ts");

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(root: string, path: string, content: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** A minimal repo with one fixed-theme board whose template is `body`, and whose `renderVals()` body is `vals`. */
function fixtureRoot(body: string, vals = "return {};"): string {
  const root = mkdtempSync(join(tmpdir(), "design-render-"));
  roots.push(root);
  write(
    root,
    "docs/design/canvas.json",
    JSON.stringify({
      boards: { "Probe.dc.html": { title: "Foundations · Probe", w: 320, h: 120 } },
    }),
  );
  write(root, "docs/design/canvas-stylesheets.json", JSON.stringify({ sheets: [] }));
  write(root, "docs/design/manifest.json", JSON.stringify({ entries: [] }));
  write(
    root,
    "docs/design/Probe.dc.html",
    `<!doctype html>
<html lang="en"><head><title>Probe</title></head><body>
<x-dc>
<helmet><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600&amp;display=swap"></helmet>
<div style="width: 320px; height: 120px; background: white; color: black; font-size: 16px">${body}</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{}'>
class Component extends DCLogic {
  renderVals() { ${vals} }
}
</script>
</body></html>
`,
  );
  return root;
}

function targetsOf(root: string, names?: string[]): RenderTarget[] {
  const read = readManifest(root);
  if (!read.ok) throw new Error(read.problems.join("\n"));
  return readBoards(root)
    .boards.filter((board) => !names || names.includes(board.name))
    .flatMap((board) =>
      renderStates(board, read.manifest.entries).map((shot) => ({ board, shot })),
    );
}

describe.skipIf(!hasChromium)("board rendering with bundled fonts", { timeout: 60_000 }, () => {
  test("system font stacks render with bundled fonts, without network access", async () => {
    const root = fixtureRoot(
      `<p style="font-family: -apple-system, 'SF Pro Text', Inter, system-ui, sans-serif; font-weight: 600">Sans ⌘K → ✓</p>
<p style="font-family: 'JetBrains Mono', ui-monospace, monospace">❯ mono ● └ █</p>
<p style="font-family: Roboto, Inter, system-ui, sans-serif">Roboto 👍</p>`,
    );
    const written = await renderShots(root, targetsOf(root), {
      out: (target) => join(root, "out", target.shot.file),
    });
    expect(written).toEqual([join(root, "out", "default.fixed.png")]);
  });

  test("text that falls back to a host font fails the render and names the family", async () => {
    const root = fixtureRoot(`<p style="font-family: serif">Generic serif</p>`);
    const error = await renderShots(root, targetsOf(root), {
      out: (target) => join(root, "out", target.shot.file),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HostFontError);
    expect((error as Error).message).toMatch(/Probe default\.fixed\.png.*Generic serif/s);
  });
});

describe.skipIf(!hasChromium)("double rendering", { timeout: 60_000 }, () => {
  test("a deterministic board renders identically twice", async () => {
    const root = fixtureRoot(`<p style="font-family: Inter">Same every time</p>`);
    const result = await renderTwice(root, targetsOf(root));
    expect(result).toEqual({ rendered: 1, differences: [] });
  });

  test("a board with random content is reported and the command exits non-zero", async () => {
    const root = fixtureRoot(
      `<div style="width: {{width}}px; height: 40px; background: black"></div>`,
      "return { width: Math.round(20 + Math.random() * 280) };",
    );
    const result = await renderTwice(root, targetsOf(root));
    expect(result.rendered).toBe(1);
    expect(result.differences).toHaveLength(1);
    expect(result.differences[0]?.target.board.name).toBe("Probe");
    expect(result.differences[0]?.pixels).toBeGreaterThan(0);

    let status = 0;
    let output = "";
    try {
      execFileSync(process.execPath, [CLI, "render-twice", "--root", root], {
        encoding: "utf8",
        stdio: "pipe",
      });
    } catch (error) {
      const failed = error as { status: number; stdout: string; stderr: string };
      status = failed.status;
      output = failed.stdout + failed.stderr;
    }
    expect(status).toBe(1);
    expect(output).toMatch(/Probe\/default\.fixed\.png: \d+ pixel\(s\) differ/);
  });

  // Regression for SIGO-571: the DeskQueue board (its cards are DeskWorkspaceWaiting now) left a 127px tile unrasterized in some captures, and BrandHalftone captured its
  // infinite dot animation at whatever frame the screenshot landed on.
  test.each(["DeskWorkspaceWaiting", "BrandHalftone"])(
    "every state of %s renders identically twice",
    { timeout: 120_000 },
    async (board) => {
      const targets = targetsOf(REPO, [board]);
      expect(targets.length).toBeGreaterThan(0);
      const result = await renderTwice(REPO, targets);
      expect(result.differences.map(({ target }) => target.shot.file)).toEqual([]);
      expect(result.rendered).toBe(targets.length);
    },
  );
});

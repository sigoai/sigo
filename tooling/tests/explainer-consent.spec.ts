import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, coreRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";

const theme = process.env.SIGO_CONSENT_THEME === "dark" ? "dark" : "light";
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: theme });

test("asks before the first Explainer without disturbing terminal input", async ({ page }) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires the isolated real herdr-core.");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-consent-");
  const core = await startCore(join(root, "core"), "explainer-consent");
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  const draft = join(root, "draft.html");
  const authored = "<!doctype html><h1>终端</h1>";
  const title = "A local Explainer";
  const release = join(root, "publish-now");
  const inputProof = join(root, "input-proof");
  const nativeStatus = join(root, "native-status");
  const agent = join(root, "codex");
  try {
    local = await startLocalEnvironment({
      root,
      coreSocket: core.socketPath,
      env: { SIGO_WEB_ASSETS: new URL("../../apps/web/dist", import.meta.url).pathname },
    });
    const state = join(root, "state");
    // A linked Account is sufficient for a local approval; no Service credential is needed to decline.
    {
      using db = new DatabaseSync(join(state, "environment.sqlite"), { timeout: 5000 });
      db.exec(`
        CREATE TABLE IF NOT EXISTS environment (
          singleton INTEGER PRIMARY KEY, id TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS account_link (
          singleton INTEGER PRIMARY KEY, service TEXT NOT NULL, account_id TEXT NOT NULL,
          linked_at INTEGER NOT NULL, unlinked_at INTEGER
        );
        INSERT INTO account_link(singleton, service, account_id, linked_at, unlinked_at)
        VALUES (1, 'http://127.0.0.1:1', 'fixture-account', 1, NULL);
      `);
      db.prepare("INSERT OR IGNORE INTO environment VALUES (1, ?)").run(local.environmentId);
    }
    writeFileSync(draft, authored);
    writeFileSync(
      agent,
      `#!/usr/bin/env python3
import os, subprocess, sys, time, tty
from pathlib import Path
tty.setraw(sys.stdin.fileno())
os.write(1, b"\\x1b]7501;state=working:app=codex\\x1b\\\\")
os.write(1, b"Ready to publish\\r\\n")
while not Path(${JSON.stringify(release)}).exists():
    time.sleep(0.05)
env = dict(os.environ)
env["SIGO_STATE_DIR"] = ${JSON.stringify(state)}
env.pop("SIGO_SERVICE_ORIGIN", None)
env.pop("SIGO_TOKEN", None)
code = subprocess.run([${JSON.stringify(compiledSigo())}, "explainer", "publish",
  ${JSON.stringify(draft)}, "--title", ${JSON.stringify(title)}, "--source-note",
  "Based on the isolated consent fixture."], env=env).returncode
Path(${JSON.stringify(nativeStatus)}).write_text(str(code))
Path(${JSON.stringify(inputProof)}).write_text(os.read(sys.stdin.fileno(), 1).hex())
while True:
    time.sleep(1)
`,
      { mode: 0o700 },
    );
    const launched = await coreRpc(core.socketPath, "terminal.run", {
      argv: [agent],
      cwd: root,
      no_parent: true,
    });
    const { address } = z.object({ address: z.string() }).parse(launched.result);
    await seedSinglePaneSpace(core.socketPath, address);
    await local.signIn(page);
    await page.goto(local.href);
    const input = page.getByRole("textbox", { name: "Terminal input" });
    await input.focus();
    await expect(input).toBeFocused();
    writeFileSync(release, "");
    await expect
      .poll(() => existsSync(nativeStatus) && readFileSync(nativeStatus, "utf8"))
      .toBe("0");

    const corner = page.locator('[data-slot="explainer-publication-consent-corner"]');
    await expect(corner.getByRole("region", { name: "Keep Explainers on Sigo?" })).toBeVisible();
    await expect(input).toBeFocused();
    const card = await corner.boundingBox();
    const caret = await input.boundingBox();
    if (!card || !caret) throw new Error("Expected a visible consent card and caret.");
    expect(card.y >= caret.y + caret.height || card.y + card.height <= caret.y).toBe(true);
    await expect(page.getByRole("dialog", { name: "Explainer Peek" })).toHaveCount(0);
    await recordDesignShot(page, {
      board: "DeskExplainerEntry",
      state: { view: "first-publish" },
      theme,
    });

    await input.fill("a");
    await expect.poll(() => existsSync(inputProof) && readFileSync(inputProof, "utf8")).toBe("61");
    await expect(corner).toHaveCount(0);
    const confirm = page.getByRole("button", { name: "Confirm", exact: true });
    await confirm.click();
    await page.getByRole("button", { name: /Keep on this (Mac|Computer)/ }).click();
    await expect(confirm).toHaveCount(0);
    expect(readFileSync(draft, "utf8")).toBe(authored);
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

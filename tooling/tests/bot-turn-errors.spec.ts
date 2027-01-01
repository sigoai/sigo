import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { startCore } from "./core-fixture.ts";

// SIGO-635 (ADR-0057, decision 0272): a Bot turn whose coding plan fails ends without an assistant message. The line
// under the message of the owner says so, and `Try again` asks about the same message once more.
// A fake `codex`, put on PATH by the login shell profiles in the test HOME (host runtime discovery,
// SIGO-634), exits 1 on its first turn and answers on the second.

const FAKE_CODEX = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex 0.99.0"; exit 0; fi
if [ "$1" = "login" ]; then exit 0; fi
cat >/dev/null
count_file="$(dirname "$0")/turns"
count=$(cat "$count_file" 2>/dev/null || echo 0)
count=$((count + 1))
echo "$count" > "$count_file"
if [ "$count" -eq 1 ]; then
  echo "error: stream disconnected" >&2
  echo "error: Codex exited (code 1)" >&2
  exit 1
fi
echo '{"type":"thread.started","thread_id":"thread_e2e"}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Second try worked."}}'
echo '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'
`;

test.describe("Bot turns without an answer (SIGO-635)", () => {
  test.setTimeout(90_000);

  test("a failed coding plan turn is told under the message, and Try again resends it", async ({
    browser,
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-turn-errors-e2e-");
    const fakeBin = join(root, "fake-bin");
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(join(fakeBin, "codex"), FAKE_CODEX, { mode: 0o755 });
    // Host daemon's HOME is `root`; each login shell reads one of these profiles.
    for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
      writeFileSync(join(root, profile), `export PATH="${fakeBin}:$PATH"\n`);
    }

    const core = await startCore(join(root, "core"), "turn-errors-e2e");
    let localEnv: BrowserBotEnvironment | undefined;
    try {
      localEnv = await startBrowserBotEnvironment({
        browser,
        root,
        coreSocket: core.socketPath,
      });
      const owner = await localEnv.owner();
      expect((await owner("/api/models/cli/detect", {})).status).toBe(200);
      const codex = {
        mode: "subscription_cli",
        provider: "codex-app-server",
        modelId: "gpt-5-codex",
        cliKind: "codex",
      };
      await localEnv.signIn(page);
      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });
      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      await sidebar.locator('[data-slot="bots-empty-new"]').click();
      const dialog = page.locator('[data-slot="new-bot-dialog"]');
      await dialog.getByLabel("Name").fill("Iris");
      await dialog.getByRole("button", { name: /^Create/ }).click();
      await expect(dialog).toBeHidden();
      // Each Bot owns its model (ADR-0057): choose Codex for Iris.
      const listed: unknown = await (await owner("/api/bots", {})).json();
      const botId = (listed as { bots: Array<{ id: string; name: string }> }).bots.find(
        (bot) => bot.name === "Iris",
      )?.id;
      expect(botId).toBeTruthy();
      const slots = await owner("/api/models/slots/update", { botId, brain: codex });
      expect(slots.status).toBe(200);

      const composer = page.getByLabel("Message Iris");
      await composer.fill("Check the JPY rounding");
      await composer.press("Enter");

      const line = page.locator('[data-slot="bot-message-line"]');
      await expect(line).toContainText(
        "No answer. Codex exited with code 1 before its first reply.",
        { timeout: 30_000 },
      );
      await expect(line.getByRole("button", { name: "Use another model" })).toBeVisible();
      // It is told once: under the message, and in no card.
      await expect(page.locator('[data-slot="bot-decision-card"]')).toHaveCount(0);

      // A reload reads the same state from the computer.
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(line).toContainText("No answer.", { timeout: 20_000 });
      await line.getByRole("button", { name: "Try again" }).click();

      await expect(page.locator('[data-slot="bot-assistant-message"]').last()).toContainText(
        "Second try worked.",
        { timeout: 30_000 },
      );
      await expect(line).toHaveCount(0);
      await expect(page.locator('[data-slot="bot-decision-card"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="bot-user-message"]')).toHaveCount(1);
    } finally {
      await localEnv?.dispose();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

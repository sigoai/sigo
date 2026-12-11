import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// SIGO-635 (ADR-0057, decision 0119): a Bot turn whose coding plan fails ends with an `Error`
// decision card instead of an assistant message, and Retry sends the same message again.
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

test.describe("Bot turn Error cards (SIGO-635)", () => {
  test.setTimeout(90_000);

  test("a failed coding plan turn shows an Error card and Retry resends the message", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-turn-errors-e2e-");
    const fakeBin = join(root, "fake-bin");
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(join(fakeBin, "codex"), FAKE_CODEX, { mode: 0o755 });
    // Companion's HOME is `root`; each login shell reads one of these profiles.
    for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
      writeFileSync(join(root, profile), `export PATH="${fakeBin}:$PATH"\n`);
    }

    const core = await startCore(join(root, "core"), "turn-errors-e2e");
    let localEnv: LocalEnvironment | undefined;
    try {
      localEnv = await startLocalEnvironment({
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
      await dialog.locator('[data-preset="blank"]').click();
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

      const card = page.locator('[data-slot="bot-decision-card"][data-kind="error"]');
      await expect(card).toBeVisible({ timeout: 30_000 });
      await expect(card).toContainText("Error");
      await expect(card).toContainText("Codex stopped before answering");
      await expect(card).toContainText("Codex exited with code 1 before its first reply.");
      await expect(card).toContainText("Last output from codex");
      await expect(card).toContainText("error: stream disconnected");
      await expect(card.getByRole("button", { name: "Open model settings" })).toBeVisible();
      await expect(page.locator('[data-slot="bot-assistant-message"]')).not.toContainText([
        "Could not generate a reply",
      ]);

      await card.getByRole("button", { name: "Retry" }).click();

      await expect(page.locator('[data-slot="bot-assistant-message"]').last()).toContainText(
        "Second try worked.",
        { timeout: 30_000 },
      );
      await expect(card).toHaveAttribute("data-state", "resolved");
      await expect(card).toContainText("You retried the message");
      await expect(page.locator('[data-slot="bot-user-message"]')).toHaveCount(1);
    } finally {
      await localEnv?.dispose();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

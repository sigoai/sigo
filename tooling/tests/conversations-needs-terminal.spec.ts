import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { FAKE_CLAUDE, FAKE_CLAUDE_SESSION_ID } from "./conversations-channel.ts";
import { layoutRpc } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// End-to-end verification of ADR-0086 "Needs the terminal" (SIGO-1035):
// - Chat displays the Needs-the-terminal banner with reason when the agent TUI enters a blocking dialog.
// - Clicking "Open in terminal" on the banner switches the pane to Terminal view as a detour, and
//   automatically returns to Chat once the dialog clears back to the normal input prompt.
// - Manually switching to Terminal view via the pane switcher clears the detour and stays in Terminal
//   even after the dialog resolves.

const FIXTURE = join(process.cwd(), "contexts/conversations/test/fixtures/claude-real-shape.jsonl");
const hc = process.env.SIGO_TEST_HC;

test("Needs-the-terminal banner detours to Terminal and auto-returns on clear, while manual switch stays in Terminal (SIGO-1035)", async ({
  page,
}) => {
  test.skip(!hc, "Real-core test: set SIGO_TEST_HC to an hc binary.");
  test.setTimeout(90_000);

  const root = mkdtempSync("/tmp/sigo-needs-terminal-");
  const environment = {
    ...process.env,
    HOME: root,
    SIGO_CLAUDE_HOME: join(root, ".claude"),
    HC_SOCKET: join(root, "core.sock"),
    XDG_STATE_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const core = (...args: string[]) =>
    execFileSync(hc!, args, { env: environment, cwd: root, encoding: "utf8", timeout: 15_000 });
  let local: LocalEnvironment | undefined;
  let coreStarted = false;

  try {
    core("server", "start");
    coreStarted = true;
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin", "fake-claude.py"), FAKE_CLAUDE);
    copyFileSync(FIXTURE, join(root, "fixture.jsonl"));

    const claude = (
      JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          "claude",
          "python3",
          "-u",
          join(root, "bin", "fake-claude.py"),
          root,
          join(root, "fixture.jsonl"),
          FAKE_CLAUDE_SESSION_ID,
        ),
      ) as { address: string }
    ).address;

    const doc = (await layoutRpc(environment.HC_SOCKET, "doc.get")).result as { version: number };
    await layoutRpc(environment.HC_SOCKET, "doc.set", {
      version: doc.version,
      value: {
        spaces: [
          {
            id: "space-needs",
            name: "NeedsTerminal",
            folder: root,
            tabs: [
              {
                id: "tab-needs",
                name: "Main",
                root: {
                  type: "block",
                  id: "pane-claude",
                  content: { terminal: claude },
                },
              },
            ],
          },
        ],
      },
    });

    local = await startLocalEnvironment({ root, coreSocket: environment.HC_SOCKET });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(local.href);

    const pane = page.locator('[data-layout-pane="pane-claude"]');
    await expect(pane).toBeVisible({ timeout: 15_000 });

    // Switch the Claude pane into Chat view.
    await expect(async () => {
      const chatTab = pane.getByRole("tab", { name: "Chat" });
      await expect(chatTab).toBeVisible({ timeout: 1000 });
      await chatTab.click();
    }).toPass({ timeout: 20_000 });

    const chatBody = pane.locator('[data-slot="pane-card-chat"]');
    await expect(chatBody).toBeVisible({ timeout: 15_000 });
    await expect(chatBody.getByRole("textbox", { name: /Message/ })).toBeVisible({
      timeout: 15_000,
    });

    // 1. Trigger an update prompt on the terminal screen -> Chat shows Needs-the-terminal banner.
    core("send", claude, "u");
    const banner = chatBody.locator('[data-slot="chat-needs-terminal"]');
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toHaveAttribute("data-reason", "update_prompt");
    await expect(banner).toContainText("Needs the terminal");
    await expect(banner).toContainText(/update prompt/i);

    // 2. Click "Open in terminal" on the banner -> switches to Terminal view as a detour.
    await banner.getByRole("button", { name: "Open in terminal" }).click();
    await expect(chatBody).toBeHidden({ timeout: 10_000 });
    await expect(pane.getByRole("tab", { name: "Terminal" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // 3. Resolve the update prompt back to the normal input prompt -> automatically returns to Chat!
    core("send", claude, "r");
    await expect(chatBody).toBeVisible({ timeout: 10_000 });
    await expect(banner).toBeHidden({ timeout: 10_000 });
    await expect(pane.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");

    // 4. Trigger a trust dialog, then switch manually via the Terminal tab -> stays in Terminal on clear!
    core("send", claude, "t");
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toHaveAttribute("data-reason", "trust_dialog");

    await pane.getByRole("tab", { name: "Terminal" }).click();
    await expect(chatBody).toBeHidden({ timeout: 10_000 });

    // Resolve the trust dialog -> pane must STAY in Terminal because the switch was manual.
    core("send", claude, "r");
    await page.waitForTimeout(1200);
    await expect(chatBody).toBeHidden();
    await expect(pane.getByRole("tab", { name: "Terminal" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  } finally {
    await local?.dispose();
    if (coreStarted) {
      try {
        core("server", "stop");
      } catch {
        // Core already exited.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

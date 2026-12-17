import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { openLoopbackConversationsChannel } from "./conversations-channel.ts";
import { layoutRpc } from "./core-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";
// Chat bridge controls S1 on a real core (SIGO-512): `sigo chat agy` drives a fake ACP agent shimmed in as `agy`,
// which reports two settings and its slash commands, and keeps a slow turn going until it is cancelled. Chat shows the
// settings and commands, Stop cancels the turn through ACP, Esc and core's stop key in the bridge's own terminal do
// too, and a rerun of the conversation sets its chosen settings again.
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

const FAKE_AGENT = fileURLToPath(
  new URL("../../contexts/conversations/test/fixtures/fake-acp-agent.mjs", import.meta.url),
);

test("Chat for a bridge terminal shows the agent's settings and commands, and stops its turns", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "Requires an isolated real hc");
  const root = mkdtempSync("/tmp/sigo-chat-controls-");
  const environment = {
    PATH: process.env.PATH,
    HOME: root,
    HC_SOCKET: join(root, "hc.sock"),
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const core = (...args: string[]) =>
    execFileSync(hc!, args, { env: environment, cwd: root, encoding: "utf8", timeout: 20_000 });
  let local: LocalEnvironment | undefined;
  let coreStarted = false;
  try {
    core("server", "start");
    coreStarted = true;
    // The bridge starts the shim by its path, as Host daemon passes the one host runtime discovery found, so a real
    // `agy` installed on this machine is never started.
    mkdirSync(join(root, "bin"));
    writeFileSync(
      join(root, "bin", "agy"),
      `#!/bin/sh\nexec '${process.execPath}' '${FAKE_AGENT}' "$@"\n`,
    );
    chmodSync(join(root, "bin", "agy"), 0o755);
    /** A bridge terminal for conversation `c1`, as the Create menu starts one. */
    const bridge = (name: string) =>
      (
        JSON.parse(
          core(
            "run",
            "--bg",
            "--no-parent",
            "--no-notify",
            "--name",
            name,
            "--label",
            "sigo.chat-bridge=agy",
            compiledSigo(),
            "chat",
            "agy",
            "--executable",
            join(root, "bin", "agy"),
            "--bridges",
            join(root, "state", "chat-bridges"),
            "--conversation",
            "c1",
          ),
        ) as { address: string }
      ).address;
    const first = bridge("agy");

    const doc = (await layoutRpc(environment.HC_SOCKET, "doc.get")).result as { version: number };
    await layoutRpc(environment.HC_SOCKET, "doc.set", {
      version: doc.version,
      value: {
        spaces: [
          {
            id: "space-bridge",
            name: "Bridge",
            folder: root,
            tabs: [
              {
                id: "tab-bridge",
                name: "Main",
                root: { id: "pane-bridge", type: "block", content: { terminal: first } },
              },
            ],
          },
        ],
      },
    });
    local = await startLocalEnvironment({ root, coreSocket: environment.HC_SOCKET });
    await local.signIn(page);
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(local.href);
    const chat = await openChat(page, "pane-bridge");
    const composer = chat.getByRole("textbox", { name: /Message/ });

    // Settings: one selector per setting the agent reports, switched through the agent.
    const mode = chat.getByRole("button", { name: "Mode: Default" });
    await expect(mode).toBeVisible({ timeout: 15_000 });
    await expect(chat.getByRole("button", { name: "Model: Gemini 4 Neon" })).toBeVisible();
    await mode.click();
    await page.getByRole("menuitemradio", { name: "Plan" }).click();
    await expect(chat.getByRole("button", { name: "Mode: Plan" })).toBeVisible({
      timeout: 10_000,
    });

    // Commands: the agent's own, once per name, with its input hint; a command goes as message text.
    await composer.fill("/");
    const commands = page.getByRole("listbox", { name: "Commands" });
    await expect(commands.getByRole("option")).toHaveText([
      /^\/compactCompact the conversation/,
      /^\/review what to reviewReview the changes/,
    ]);
    await composer.fill("/comp");
    await composer.press("Enter");
    // Commands show only once the bridge records them as a command row (role="note", decision 0119).
    await expect(chat.getByRole("note").getByText("/compact", { exact: true })).toBeVisible({
      timeout: 10_000,
    });

    // Stop from Chat: the agent ends its turn as cancelled; what it said stays, and the turn ends as Stopped.
    const stopped = chat.getByRole("note").filter({ hasText: "Stopped" });
    await composer.fill("answer slowly");
    await composer.press("Enter");
    await expect(chat.getByText("Working on it")).toBeVisible({ timeout: 15_000 });
    await chat.getByRole("button", { name: "Stop" }).click();
    await expect(stopped).toHaveCount(1, { timeout: 15_000 });
    await expect(chat.getByRole("button", { name: "Stop" })).toHaveCount(0);

    // In the bridge's own terminal, core's stop key and Esc stop a turn too.
    core("send", first, "answer slowly");
    await expect(chat.getByRole("button", { name: "Stop" })).toBeVisible({ timeout: 15_000 });
    expect(JSON.parse(core("interrupt", first, "--json", "--timeout", "5"))).toMatchObject({
      outcome: "stopped",
    });
    await expect(stopped).toHaveCount(2, { timeout: 15_000 });
    core("send", first, "answer slowly");
    await expect(chat.getByRole("button", { name: "Stop" })).toBeVisible({ timeout: 15_000 });
    core("keys", first, "esc");
    await expect(stopped).toHaveCount(3, { timeout: 15_000 });
    await expect(page.getByText(/You said: answer slowly/)).toHaveCount(0);

    // Ctrl+C while idle ends the bridge; running the conversation again sets the mode chosen in it again.
    core("keys", first, "ctrl+c");
    await expect.poll(() => core("ls", "--json"), { timeout: 15_000 }).not.toContain(first);
    const again = bridge("agy-again");
    const owner = await local.owner();
    type Inbox = {
      entries: { reference: { environmentId: string; coreId: string; terminalId: string } }[];
    };
    const reference = async () =>
      ((await (await owner("/api/inbox")).json()) as Inbox).entries.find(
        (entry) => entry.reference.terminalId === again,
      )?.reference;
    await expect.poll(reference, { timeout: 15_000 }).toBeTruthy();
    const channel = (await openLoopbackConversationsChannel(local.origin, owner.cookie)).channel!;
    channel.send({ id: 1, op: "open", reference: (await reference())! });
    await expect
      .poll(() => channel.frames.find((frame) => frame.op === "config"), { timeout: 15_000 })
      .toMatchObject({
        options: [
          { id: "model", value: "gemini-4-neon" },
          { id: "mode", value: "plan" },
        ],
      });
    channel.close();
  } finally {
    await local?.dispose();
    if (coreStarted) {
      try {
        core("server", "stop");
      } catch {
        // The core may already be gone; the root is removed either way.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

/** Switches a pane to Chat once its agent's status reaches the Inbox, and returns the Chat layer. */
async function openChat(page: Page, pane: string): Promise<Locator> {
  const card = page.locator(`[data-layout-pane="${pane}"]`);
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(async () => {
    await card.getByRole("button", { name: "Pane menu" }).click();
    await expect(page.getByRole("menuitemradio", { name: /Chat/ })).toBeEnabled({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.getByRole("menuitemradio", { name: /Chat/ }).click();
  return card.locator('[data-slot="pane-card-chat"]');
}

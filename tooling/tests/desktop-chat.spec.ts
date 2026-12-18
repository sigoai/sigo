import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { FAKE_CLAUDE, FAKE_CLAUDE_SESSION_ID } from "./conversations-channel.ts";
import { layoutRpc } from "./core-fixture.ts";
import { readServingHolder } from "./desktop-daemon-client.ts";
import { launchDesktop } from "./desktop-fixture.ts";

// Chat view in Desktop (SIGO-490): the Chat channel reaches Host daemon over the Secure channel port,
// like every other stream, and reopens the conversation by itself after Host daemon restarts. The composer's image
// previews load under the workbench's content policy.

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const FIXTURE = new URL(
  "../../contexts/conversations/test/fixtures/claude-real-shape.jsonl",
  import.meta.url,
);

test("Desktop Chat reads a Claude transcript over the hosted channel and survives a Host daemon restart @desktop", async () => {
  test.setTimeout(180_000);
  const hc = process.env.SIGO_TEST_HC;
  test.skip(
    process.platform !== "darwin" || process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
    "Requires macOS Electron and an isolated real core.",
  );
  const root = mkdtempSync("/tmp/sigo-desktop-chat-");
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
    execFileSync(hc!, args, { env: environment, cwd: root, encoding: "utf8", timeout: 15_000 });
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  let coreStarted = false;
  try {
    core("server", "start");
    coreStarted = true;
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin", "fake-claude.py"), FAKE_CLAUDE);
    copyFileSync(FIXTURE, join(root, "fixture.jsonl"));
    // Desktop's Host daemon reads `$HOME/.claude`, and HOME is `root` for both.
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
    const plain = (
      JSON.parse(
        core("run", "--bg", "--no-parent", "--no-notify", "--name", "plain", "/bin/sleep", "600"),
      ) as { address: string }
    ).address;
    const doc = (await layoutRpc(environment.HC_SOCKET, "doc.get")).result as { version: number };
    await layoutRpc(environment.HC_SOCKET, "doc.set", {
      version: doc.version,
      value: {
        spaces: [
          {
            id: "space-chat",
            name: "Chat",
            folder: root,
            tabs: [
              {
                id: "tab-chat",
                name: "Main",
                root: {
                  type: "row",
                  id: "tab-chat",
                  children: [
                    { id: "pane-claude", type: "block", content: { terminal: claude } },
                    { id: "pane-plain", type: "block", content: { terminal: plain } },
                  ],
                },
              },
            ],
          },
        ],
      },
    });

    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: environment.HC_SOCKET } });
    const window = await app.firstWindow();
    const pane = window.locator('[data-layout-pane="pane-claude"]');
    await expect(pane).toBeVisible({ timeout: 30_000 });
    const chat = pane.locator('[data-slot="pane-card-chat"]');
    const openChat = () =>
      expect(async () => {
        if ((await chat.count()) > 0) return;
        await pane.getByRole("button", { name: "Pane menu" }).click();
        await window.getByRole("menuitemradio", { name: /Chat/ }).click({ timeout: 1000 });
        await expect(chat).toHaveCount(1, { timeout: 1000 });
      }).toPass({ timeout: 30_000 });
    await openChat();
    await expect(chat.getByText("[redacted user text]").first()).toBeVisible({ timeout: 15_000 });
    // The composer previews an attached image from an object URL, which the workbench policy must allow.
    await chat
      .locator('[data-slot="chat-composer"] input[type="file"]')
      .setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: PNG });
    const preview = chat.getByRole("img", { name: "Pasted image 1" });
    await expect(preview).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);

    // Kill the managed Host daemon; Desktop restarts it and Chat reads the transcript again over a fresh channel.
    const hostDaemonPid = async (): Promise<number[]> => {
      const statusPid = await window
        .evaluate(async () => {
          const bridge = (
            globalThis as {
              desktopWorkbench?: {
                daemon?: { status(): Promise<{ daemon?: { pid?: number } }> };
              };
            }
          ).desktopWorkbench;
          if (!bridge?.daemon) return undefined;
          try {
            const status = await bridge.daemon.status();
            return status.daemon?.pid;
          } catch {
            return undefined;
          }
        })
        .catch(() => undefined);
      if (typeof statusPid === "number" && statusPid > 0) return [statusPid];
      return app!.evaluate(({ app: electronApp }) =>
        electronApp
          .getAppMetrics()
          .filter((metric) => metric.type === "Utility" && metric.name === "Sigo Host daemon")
          .map(({ pid }) => pid),
      );
    };
    const [before] = await hostDaemonPid();
    expect(before).toBeGreaterThan(0);
    process.kill(before!, "SIGKILL");
    await expect
      .poll(async () => ((await hostDaemonPid()) ?? before) !== before, { timeout: 30_000 })
      .toBe(true);
    await openChat();
    await expect(chat.getByText("[redacted user text]").first()).toBeVisible({ timeout: 30_000 });
    core("keys", claude, "a", "enter");
    await expect(chat.getByText("appended reply")).toBeVisible({ timeout: 30_000 });
  } finally {
    await app?.close();
    if (coreStarted) {
      try {
        core("server", "stop");
      } catch {
        // The core may already be gone.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

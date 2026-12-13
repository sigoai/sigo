import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { layoutRpc } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// F4 (SIGO-102): Inbox row subtitle shows the terminal's Space name; a terminal needs a Pane to become a standalone entry.
// Expectations come from an independent source: write core's herdr-app layout document directly and inspect the page without creating layout via UI.
// Runs against the local page (Local owner, ADR-0014); Desktop uses the same Host daemon API and is not run separately.

const hc = process.env.SIGO_TEST_HC;

const PROBE = String.raw`
import sys
def report(fields): print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)
for line in sys.stdin:
    command = line.strip()
    if command == 'b': report('state=blocked:kind=question')
    elif command == 'w': report('state=working')
    elif command == 'q': sys.exit(0)
`;

function isolatedCore(root: string, socket: string) {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const core = (...args: string[]) =>
    execFileSync(hc!, args, { env, cwd: root, encoding: "utf8", timeout: 15_000 });
  writeFileSync(join(root, "probe.py"), PROBE);
  return {
    core,
    start() {
      core("server", "start");
      const { address } = JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          "ask",
          "python3",
          "-u",
          join(root, "probe.py"),
        ),
      ) as { address: string };
      return address;
    },
    report(address: string, command: string) {
      core("keys", address, command, "enter");
    },
    stop() {
      core("server", "stop");
    },
  };
}

function space(id: string, name: string, terminal: string) {
  return {
    id,
    name,
    folder: "",
    tabs: [
      {
        id: `tb-${id}`,
        name: "Main",
        root: {
          type: "row",
          id: `tb-${id}`,
          children: [{ id: `p-${id}`, type: "block", content: { terminal } }],
        },
      },
    ],
  };
}

async function readVersion(socketPath: string) {
  const reply = await layoutRpc(socketPath, "doc.get");
  return (reply.result as { version: number }).version;
}

async function writeSpaces(socketPath: string, spaces: object[]) {
  const version = await readVersion(socketPath);
  const reply = await layoutRpc(socketPath, "doc.set", { version, value: { spaces } });
  expect(reply.result).toEqual({ version: version + 1 });
}

const subtitle = (sidebar: ReturnType<Page["locator"]>, address: string) =>
  sidebar.locator(`[data-inbox-entry*='"${address}"'] [data-slot="inbox-space"]`);

test("本机页面：Inbox 行副标题跟随共享布局，停放的 Agent 从列表移除", async ({ page }) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(180_000);
  const root = mkdtempSync("/tmp/sigo-inbox-space-");
  const socket = join(root, "hc.sock");
  const { start, report, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const address = start();
    started = true;
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(local.href);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    // The local unit is called a Space in the sidebar (ADR-0056).
    await expect(sidebar.getByRole("button", { name: "Spaces", exact: true })).toBeVisible();
    await expect(sidebar.getByText(/\bProjects\b/)).toHaveCount(0);
    // No terminal has reported agent state yet: Inbox shows empty-state copy.
    await expect(
      sidebar.getByText("No terminals on this computer have reported agent status yet."),
    ).toBeVisible({
      timeout: 20_000,
    });
    report(address, "b");
    await expect(
      sidebar.getByText("No terminals on this computer have reported agent status yet."),
    ).toHaveCount(0);
    await expect(sidebar.locator(`[data-inbox-entry*='"${address}"']`)).toHaveCount(0);

    // Place terminal into alpha's Pane: subtitle updates to the Space name.
    await writeSpaces(socket, [space("sp-alpha", "alpha", address)]);
    await expect(subtitle(sidebar, address)).toHaveText("alpha", { timeout: 15_000 });

    // Move terminal to beta: subtitle updates accordingly.
    await writeSpaces(socket, [space("sp-beta", "beta", address)]);
    await expect(subtitle(sidebar, address)).toHaveText("beta", { timeout: 15_000 });

    // Once the terminal is detached from the shared layout, its Inbox row disappears.
    await writeSpaces(socket, [space("sp-beta", "beta", "t-other")]);
    await expect(sidebar.locator(`[data-inbox-entry*='"${address}"']`)).toHaveCount(0, {
      timeout: 15_000,
    });

    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "local-inbox-space.png"),
    });
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

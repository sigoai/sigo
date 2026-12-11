import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { captureScreen, layoutRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import {
  retryUntilRecovered,
  startLinkedEnvironment,
  type LinkedEnvironment,
} from "./linked-environment.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { openWorkbenchTerminal } from "./scene-fixture.ts";

// G6a (SIGO-110): Pane error and disconnected states (DeskStatePanes design board).
// - Process exited: probe exits with code 1 in an isolated real core and the Pane shows the exit code; after "Rerun", the new process has a different PID
//   (read via `hc get`, independent of UI), and the layout Pane points to the new Terminal (read directly from core's herdr-app doc).
//   Runs on Local workbench (Local owner, ADR-0014); Desktop shares the Host daemon API and is not duplicated here.
// - Remote computer unreachable: open the computer via Relay, stop Host daemon, and verify the Pane keeps the dimmed last frame (text on xterm canvas) with an unreachable bar;
//   restart Host daemon and click "Retry" to recover and reconnect to the same process. Because restarting Local workbench's Host daemon rotates local credentials
//   (requiring a fresh `sigo open`), the unreachable bar is only meaningful over Relay and is tested there.
// Take-control banners are verified alongside the takeover flow in control-holder.spec.

const hc = process.env.SIGO_TEST_HC;

const PROBE = String.raw`
import sys
print('probe ready', flush=True)
for line in sys.stdin:
    if line.strip() == 'q':
        print('probe failing', flush=True)
        sys.exit(1)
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
    start() {
      core("server", "start");
      const { address } = JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          "exit-probe",
          "python3",
          "-u",
          join(root, "probe.py"),
        ),
      ) as { address: string };
      return address;
    },
    /** Terminal facts recorded by core: state, exit code, pid. */
    facts(address: string) {
      return JSON.parse(core("get", address, "--json")) as {
        state: string;
        exit_code: number | null;
        pid: number;
      };
    },
    /** Terminal addresses in the directory, including finished ones. */
    addresses() {
      const { terminals } = JSON.parse(core("ls", "--all", "--json")) as {
        terminals: { address: string }[];
      };
      return terminals.map(({ address }) => address);
    },
    fail(address: string) {
      core("keys", address, "q", "enter");
    },
    stop() {
      core("server", "stop");
    },
  };
}

type Core = ReturnType<typeof isolatedCore>;

async function writeLayout(socketPath: string, terminal: string) {
  const { version } = (await layoutRpc(socketPath, "doc.get")).result as { version: number };
  const value = {
    spaces: [
      {
        id: "sp-exit",
        name: "exit",
        folder: "",
        tabs: [
          {
            id: "tb-exit",
            name: "Main",
            root: {
              type: "row",
              id: "tb-exit",
              children: [{ id: "p-exit", type: "block", content: { terminal } }],
            },
          },
        ],
      },
    ],
  };
  const reply = await layoutRpc(socketPath, "doc.set", { version, value });
  expect(reply.result).toEqual({ version: version + 1 });
}

/** Current terminal placed in pane p-exit in the layout. */
async function paneTerminal(socketPath: string) {
  const { value } = (await layoutRpc(socketPath, "doc.get")).result as {
    value: { spaces: { tabs: { root: { children: { content: { terminal: string } }[] } }[] }[] };
  };
  return value.spaces[0]?.tabs[0]?.root.children[0]?.content.terminal;
}

/** Shared between Web and Desktop: watch probe exit with code 1, show code; "Rerun" starts a new process and updates pane to new terminal. */
async function checkExit(page: Page, core: Core, socket: string, first: string, evidence: string) {
  const pane = page.locator('[data-slot="pane-card"]');
  await expect(pane.locator('[data-slot="pane-grid"]')).toBeVisible({ timeout: 20_000 });
  await expect(pane.getByRole("button", { name: "Take control", exact: true })).toHaveCount(0);
  const before = core.facts(first);
  expect(before.state).toBe("live");

  core.fail(first);
  const bar = pane.locator('[data-slot="pane-exit"]');
  await expect(bar).toContainText(/^Process exited · code 1 · (just now|\d+ min ago)/, {
    timeout: 15_000,
  });
  expect(core.facts(first)).toMatchObject({ state: "finished", exit_code: 1 });
  // After exit: header switches to exited icon, hides control capsule, and preserves screen.
  await expect(pane.locator('[data-slot="pane-exited"]')).toBeVisible();
  await expect(pane.getByRole("button", { name: "Take control", exact: true })).toHaveCount(0);
  await expect(pane.locator("canvas")).toHaveCount(1);
  await page.screenshot({ path: join(evidence, "exited.png") });

  await bar.getByRole("button", { name: "Rerun" }).click();
  await expect.poll(() => paneTerminal(socket), { timeout: 15_000 }).not.toBe(first);
  const second = (await paneTerminal(socket))!;
  const after = core.facts(second);
  expect(after.state).toBe("live");
  expect(after.pid).not.toBe(before.pid);
  // Old finished terminal is no longer shown in any pane: removed from directory so Rerun does not accumulate entries.
  await expect.poll(() => core.addresses()).not.toContain(first);
  expect(core.addresses()).toContain(second);
  // Pane switches to new terminal: exit bar disappears and observation resumes.
  await expect(bar).toHaveCount(0, { timeout: 15_000 });
  await expect(pane.locator("canvas")).toHaveCount(1, { timeout: 15_000 });
  return { first, second, pids: [before.pid, after.pid] };
}

test("local workbench: pane shows exit code 1 after program exits and Rerun starts a new process", async ({
  page,
}) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(150_000);
  const root = mkdtempSync("/tmp/sigo-pane-exit-");
  const socket = join(root, "hc.sock");
  const core = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const first = core.start();
    started = true;
    await writeLayout(socket, first);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(local.href);
    const evidence = process.env.SIGO_EVIDENCE_DIR ?? root;
    console.log("本机页面重新运行", await checkExit(page, core, socket, first, evidence));
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) core.stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("经中继：远端电脑失联时保留调暗的最后一帧，「重试」后恢复", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const root = mkdtempSync("/tmp/sigo-pane-lost-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "lost-probe");
    await seedSinglePaneSpace(core.socketPath);
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const screen = await captureScreen(page);
    await linked.signIn(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(linked.remoteHref);
    await linked.confirmDevices(page);
    // Open the pinned probe from the sidebar to verify the pane-specific unreachable bar.
    await openWorkbenchTerminal(
      page,
      page.getByRole("link", { name: "lost-probe", exact: true }),
      page.getByRole("region", { name: "lost-probe", exact: true }),
    );
    const viewport = page.getByRole("region", { name: "Terminal screen" });
    const readScreen = () => screen(viewport.locator("canvas"));
    core.update("a");
    await expect.poll(readScreen).toContain("KEYS[61]");

    await linked.hostDaemon.stop();
    const bar = page.locator('[data-slot="pane-lost-bar"]');
    await expect(bar).toContainText(
      /(just went unreachable|unreachable for \d+ min) · this is the view from before it went offline; the agent keeps running/,
      {
        timeout: 30_000,
      },
    );
    // Last frame remains (text on canvas unchanged) and dims; disconnect banner and "Reconnect terminal" do not appear.
    await expect.poll(readScreen).toContain("KEYS[61]");
    await expect(viewport).toHaveAttribute("data-lost", "true");
    await expect(page.getByRole("button", { name: "Reconnect terminal" })).toHaveCount(0);
    await expect(page.getByText("Could not reach this computer")).toHaveCount(0);
    const evidence = process.env.SIGO_EVIDENCE_DIR ?? root;
    await page.screenshot({ path: join(evidence, "computer-lost.png") });

    // Clicking "Retry" while computer is still offline: remains unreachable, screen stays visible.
    await bar.getByRole("button", { name: "Retry" }).click();
    await expect(bar).toBeVisible();
    await expect.poll(readScreen).toContain("KEYS[61]");

    await linked.restartHostDaemon();
    core.update("b");
    await retryUntilRecovered(bar, bar.getByRole("button", { name: "Retry" }));
    await expect(viewport).not.toHaveAttribute("data-lost");
    await expect(page.locator('[data-slot="pane-grid"]')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Take control", exact: true })).toHaveCount(0);
    await expect.poll(readScreen, { timeout: 20_000 }).toContain("KEYS[6162]");
  } finally {
    await linked?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("retryUntilRecovered: a notice that leaves before its Retry is clickable does not stall the loop", async ({
  page,
}) => {
  // SIGO-350: the workbench recovers on its own backoff, so the lost bar can go away after the visibility check but
  // before the Retry click lands. Model that order without a core: the button is busy, then the notice is removed.
  await page.setContent(`
    <div data-slot="notice"><button type="button" disabled>Retry</button></div>
    <script>setTimeout(() => document.querySelector('[data-slot="notice"]').remove(), 1000);</script>
  `);
  const notice = page.locator('[data-slot="notice"]');
  await expect(notice).toBeVisible();
  const started = Date.now();
  await retryUntilRecovered(notice, notice.getByRole("button", { name: "Retry" }));
  // One bounded click plus a re-check, far below the 45 s budget an unbounded click would consume.
  expect(Date.now() - started).toBeLessThan(10_000);
});

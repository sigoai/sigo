import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { startHostDaemon } from "../../apps/host-daemon/src/daemon.ts";
import { issueLocalOwnerToken, readLocalCredential } from "../../contexts/access/src/server.ts";
import {
  FILES_AGENT_WRITE_TTL_MS,
  type FilesWatchEvent,
} from "../../contexts/files/src/contract.ts";
import {
  terminalDirectorySchema,
  type TerminalReference,
} from "../../contexts/terminals/src/contract.ts";
import { layoutRpc } from "./core-fixture.ts";
import { openLoopbackFilesChannel, openPortFilesChannel } from "./files-channel.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";

// Real-core protocol and browser E2E suite for agent write attribution and "just-written lines" tinting
// (ADR-0038, ADR-0039, Decision 0081, SIGO-430):
// 1. Protocol test against a real isolated `herdr-core` (OSC 7501 `working` status):
//    - Non-agent shell writing a file produces NO agent-write mark.
//    - Single `working` agent terminal writing a file marks it with `agentName` on all watching clients.
//    - Mark expires automatically 4 s after the last write across all watching clients.
//    - Two `working` agent terminals in the same Files root omit `agentName` (`null`).
//    - Idle/done agent writing a file produces NO agent-write mark.
// 2. Real-core Playwright UI test:
//    - Live dot in Files rail (`role="img"`, `aria-label="An agent is writing this file"`).
//    - Open Peek live status strip (`"claude is writing this file"`, `"Updated just now"`),
//      live content refresh, and `data-just-written="true"` line tinting, all clearing after 4 s.

const hc = process.env.SIGO_TEST_HC;

const AGENT_PROBE = String.raw`
import os, sys

repo_root = sys.argv[1]

def report(fields):
    print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)

for raw in sys.stdin:
    cmd = raw.strip()
    if cmd == 'work-claude':
        report('state=working:app=claude')
    elif cmd == 'work-codex':
        report('state=working:app=codex')
    elif cmd == 'idle':
        report('state=idle:app=claude')
    elif cmd == 'done':
        report('state=done:app=claude')
    elif cmd.startswith('write:'):
        _, rel_path, payload = cmd.split(':', 2)
        target = os.path.join(repo_root, rel_path)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, 'w', encoding='utf-8') as f:
            f.write(payload.replace('\\n', '\n'))
    elif cmd == 'quit':
        break
`;

function startIsolatedCore(root: string, socketPath: string) {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    HC_SOCKET: socketPath,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const probeScript = join(root, "agent-probe.py");
  writeFileSync(probeScript, AGENT_PROBE);

  const runHc = (args: readonly string[], cwd: string = root): string =>
    execFileSync(hc!, [...args], { env, cwd, encoding: "utf8", timeout: 15_000 });

  runHc(["server", "start"]);

  return {
    spawnProbe(name: string, cwd: string, repoRoot: string): string {
      const out = runHc(
        [
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          name,
          "python3",
          "-u",
          probeScript,
          repoRoot,
        ],
        cwd,
      );
      return (JSON.parse(out) as { address: string }).address;
    },
    sendLine(address: string, line: string): void {
      runHc(["send", address, line]);
    },
    getTerminal(address: string): {
      address: string;
      status: { state?: string; app?: string } | null;
      reported?: boolean;
      foreground?: { cwd?: string } | null;
      cwd?: string;
    } {
      return JSON.parse(runHc(["get", address, "--json"])) as {
        address: string;
        status: { state?: string; app?: string } | null;
        reported?: boolean;
        foreground?: { cwd?: string } | null;
        cwd?: string;
      };
    },
    stop(): void {
      try {
        runHc(["server", "stop"]);
      } catch {
        // Core may already be stopped during cleanup.
      }
    },
  };
}

async function redeemLocalOwnerCookie(origin: string, stateDirectory: string): Promise<string> {
  const credential = readLocalCredential(stateDirectory);
  if (!credential) throw new Error("Missing local credential.");
  const redeemed = await fetch(new URL("/api/local/session", origin), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: issueLocalOwnerToken(credential) }),
  });
  expect(redeemed.status).toBe(200);
  const cookie = redeemed.headers.getSetCookie()[0]?.split(";")[0];
  if (!cookie) throw new Error("Missing local owner cookie.");
  return cookie;
}

async function findTerminalReference(
  fetchDirectory: () => Promise<Response>,
  terminalName: string,
): Promise<TerminalReference> {
  const response = await fetchDirectory();
  expect(response.status).toBe(200);
  const directory = terminalDirectorySchema.parse(await response.json());
  for (const core of directory.cores) {
    const terminal = core.terminals.find(
      (item) => item.name === terminalName || item.title === terminalName,
    );
    if (terminal) {
      return {
        environmentId: directory.environmentId,
        coreId: core.coreId,
        address: terminal.address,
      };
    }
  }
  throw new Error(`Terminal "${terminalName}" not found in directory.`);
}

async function seedSinglePaneLayout(
  coreSocketPath: string,
  folder: string,
  address: string,
): Promise<void> {
  const currentDoc = (await layoutRpc(coreSocketPath, "doc.get")).result as {
    version: number;
  };
  const layoutDoc = {
    spaces: [
      {
        id: "space-agent-write",
        name: "Agent Write Demo",
        folder,
        tabs: [
          {
            id: "tab-agent-write",
            name: "SIGO-13 wrap-up",
            root: {
              type: "block",
              id: "pane-claude",
              content: { terminal: address },
            },
          },
        ],
      },
    ],
  };
  expect(
    (
      await layoutRpc(coreSocketPath, "doc.set", {
        version: currentDoc.version,
        value: layoutDoc,
      })
    ).result,
  ).toEqual({ version: currentDoc.version + 1 });
}

test.describe("Agent write signal & just-written lines (real isolated core, SIGO-430)", () => {
  test.skip(!hc, "requires real isolated herdr-core (SIGO_TEST_HC)");

  test("protocol: OSC 7501 working agent marks writes with agentName across clients, expires after 4 s, omits name for two agents, and ignores non-agent shells", async () => {
    const root = mkdtempSync("/tmp/sf-aw-p-");
    const socketPath = join(root, "hc.sock");
    const stateDirectory = join(root, "state");
    const fixture = createFilesRepoFixture("sigo-aw-repo-");
    const core = startIsolatedCore(root, socketPath);

    let hostDaemonClose: (() => Promise<void>) | undefined;
    try {
      const agentOne = core.spawnProbe("agent-one", fixture.nestedDir, fixture.repoDir);
      const agentTwo = core.spawnProbe("agent-two", fixture.repoDir, fixture.repoDir);
      const plainShell = core.spawnProbe("plain-shell", fixture.repoDir, fixture.repoDir);

      const started = await startHostDaemon({
        host: "desktop",
        stateDirectory,
        port: 0,
        coreSockets: [socketPath],
      });
      if (started.kind !== "started") throw new Error("Failed to start in-process Host daemon.");
      const { hostDaemon } = started;
      hostDaemonClose = () => hostDaemon.stop();

      const origin = `http://127.0.0.1:${hostDaemon.port}`;
      const cookie = await redeemLocalOwnerCookie(origin, stateDirectory);
      const rootRef = await findTerminalReference(
        () =>
          fetch(new URL("/api/terminals", origin), {
            method: "POST",
            headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
            body: "{}",
          }),
        "agent-one",
      );

      const wsOpened = await openLoopbackFilesChannel(origin, cookie);
      const portOpened = openPortFilesChannel(hostDaemon, cookie);
      expect(wsOpened.status).toBe(200);
      expect(portOpened.status).toBe(200);
      if (!wsOpened.channel || !portOpened.channel) {
        throw new Error("Expected both Files channels to open.");
      }

      const wsEvents: FilesWatchEvent[] = [];
      const portEvents: FilesWatchEvent[] = [];
      let stopWs: (() => void) | undefined;
      let stopPort: (() => void) | undefined;

      try {
        const openedRoot = await wsOpened.channel.client.openRoot(rootRef);
        const portRoot = await portOpened.channel.client.openRoot(rootRef);
        expect(portRoot.handle).toBe(openedRoot.handle);

        stopWs = await wsOpened.channel.client.watchRoot(openedRoot.handle, (ev) =>
          wsEvents.push(ev),
        );
        stopPort = await portOpened.channel.client.watchRoot(openedRoot.handle, (ev) =>
          portEvents.push(ev),
        );

        // Wait briefly for OS watcher startup to settle.
        await new Promise((resolve) => setTimeout(resolve, 250));

        // 1. Non-agent terminal writes a file -> file watch fires, ZERO agentWrites mark.
        core.sendLine(plainShell, "write:README.md:# Plain shell edit\\n");
        await expect
          .poll(() => wsEvents.some((ev) => ev.files.some((f) => f.path === "README.md")), {
            timeout: 6_000,
          })
          .toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 400));
        expect(wsEvents.some((ev) => (ev.agentWrites?.length ?? 0) > 0)).toBe(false);
        expect(portEvents.some((ev) => (ev.agentWrites?.length ?? 0) > 0)).toBe(false);

        // 2. Single OSC 7501 `working` agent (`claude`) writes a file -> BOTH clients receive mark with agentName="claude".
        core.sendLine(agentOne, "work-claude");
        await expect
          .poll(() => core.getTerminal(agentOne).status?.state, { timeout: 6_000 })
          .toBe("working");
        // Allow Host daemon's AgentProjection to receive the status delta before the file write.
        await new Promise((resolve) => setTimeout(resolve, 350));

        const writeStartedAt = Date.now();
        core.sendLine(agentOne, "write:src/index.ts:export const version = 2;\\n");

        const latestAgentWrites = (list: readonly FilesWatchEvent[]) => {
          for (let i = list.length - 1; i >= 0; i -= 1) {
            const writes = list[i]?.agentWrites;
            if (writes !== undefined) return writes;
          }
          return undefined;
        };

        await expect
          .poll(() => latestAgentWrites(wsEvents), { timeout: 6_000 })
          .toEqual([
            expect.objectContaining({
              path: "src/index.ts",
              agentName: "claude",
            }),
          ]);
        await expect
          .poll(() => latestAgentWrites(portEvents), { timeout: 6_000 })
          .toEqual([
            expect.objectContaining({
              path: "src/index.ts",
              agentName: "claude",
            }),
          ]);

        const activeMark = latestAgentWrites(wsEvents)?.[0];
        expect(activeMark).toBeDefined();
        expect((activeMark?.expiresAt ?? 0) - (activeMark?.updatedAt ?? 0)).toBe(
          FILES_AGENT_WRITE_TTL_MS,
        );

        // 3. After 4 s without further writes, mark clears automatically on BOTH clients.
        await expect
          .poll(() => latestAgentWrites(wsEvents), { timeout: 8_000, intervals: [200] })
          .toEqual([]);
        await expect
          .poll(() => latestAgentWrites(portEvents), { timeout: 4_000, intervals: [100] })
          .toEqual([]);
        expect(Date.now() - writeStartedAt).toBeGreaterThanOrEqual(3_500);

        // 4. Two `working` agents in the same Files root -> mark omits agentName (`null`).
        core.sendLine(agentTwo, "work-codex");
        await expect
          .poll(() => core.getTerminal(agentTwo).status?.state, { timeout: 6_000 })
          .toBe("working");
        await new Promise((resolve) => setTimeout(resolve, 350));

        core.sendLine(agentOne, "write:src/index.ts:export const version = 3;\\n");
        await expect
          .poll(() => latestAgentWrites(wsEvents), { timeout: 6_000 })
          .toEqual([
            expect.objectContaining({
              path: "src/index.ts",
              agentName: null,
            }),
          ]);
        await expect
          .poll(() => latestAgentWrites(portEvents), { timeout: 6_000 })
          .toEqual([
            expect.objectContaining({
              path: "src/index.ts",
              agentName: null,
            }),
          ]);

        // 5. Transition both agents out of `working` -> subsequent write does NOT mark.
        core.sendLine(agentOne, "done");
        core.sendLine(agentTwo, "idle");
        await expect
          .poll(() => core.getTerminal(agentOne).status?.state, { timeout: 6_000 })
          .toBe("done");
        await expect
          .poll(() => core.getTerminal(agentTwo).status?.state, { timeout: 6_000 })
          .toBe("idle");

        // Wait for the previous mark to expire first.
        await expect
          .poll(() => latestAgentWrites(wsEvents), { timeout: 8_000, intervals: [200] })
          .toEqual([]);

        const seqBeforeIdleWrite = wsEvents.at(-1)?.seq ?? 0;
        core.sendLine(agentOne, "write:README.md:# Done agent edit\\n");
        await expect
          .poll(
            () =>
              wsEvents.some(
                (ev) => ev.seq > seqBeforeIdleWrite && ev.files.some((f) => f.path === "README.md"),
              ),
            { timeout: 6_000 },
          )
          .toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 350));
        expect(latestAgentWrites(wsEvents)).toEqual([]);
      } finally {
        stopWs?.();
        stopPort?.();
        wsOpened.channel.close();
        portOpened.channel.close();
      }
    } finally {
      await hostDaemonClose?.();
      core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("browser UI: shows Files rail live dot, Peek live status strip, and just-written line tinting on live agent write and clears after 4 s", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    const root = mkdtempSync("/tmp/sf-aw-ui-");
    const socketPath = join(root, "hc.sock");
    const fixture = createFilesRepoFixture("sigo-aw-ui-repo-");
    const targetFile = join(fixture.repoDir, "workspace-layout.tsx");
    const initialLines = [
      "import { useState } from 'react';",
      "import { PaneFrame } from '../../ui/pane-frame';",
      "import { resolvePaneDrop } from './pane-drop';",
      "",
      "export function WorkbenchLayout({ layout, focusId }: WorkbenchLayoutProps) {",
      "  const [dragging, setDragging] = useState(null);",
      "  return (",
      '    <div className="workspace-grid">',
      "      <PaneFrame focused={focusId === 'a'} />",
      "    </div>",
      "  );",
      "}",
      "",
    ];
    writeFileSync(targetFile, initialLines.join("\n"));

    const core = startIsolatedCore(root, socketPath);
    let env: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
    try {
      const agentAddr = core.spawnProbe("claude", fixture.repoDir, fixture.repoDir);
      await seedSinglePaneLayout(socketPath, fixture.repoDir, agentAddr);

      env = await startLocalEnvironment({ root, coreSocket: socketPath });
      await env.signIn(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(env.href);

      const pane = page.locator('[data-layout-pane="pane-claude"]');
      await expect(pane).toBeVisible({ timeout: 15_000 });
      await pane.click();

      // Open Files rail and peek `workspace-layout.tsx`.
      await page.getByRole("button", { name: "Show files" }).click();
      const row = page.locator('[role="treeitem"][data-files-path="workspace-layout.tsx"]');
      await expect(row).toBeVisible({ timeout: 10_000 });
      await row.click();

      const peek = page.locator('[data-slot="file-peek"]');
      await expect(peek).toBeVisible({ timeout: 10_000 });
      await expect(peek.locator('[data-slot="file-peek-code"]')).toContainText("WorkbenchLayout");
      await expect(row.getByRole("img", { name: "An agent is writing this file" })).toHaveCount(0);
      await expect(peek.locator('[data-slot="file-peek-strip"]')).toHaveCount(0);

      // Agent enters `working` (`In progress`) and writes updated lines 8-10.
      core.sendLine(agentAddr, "work-claude");
      await expect
        .poll(() => core.getTerminal(agentAddr).status?.state, { timeout: 6_000 })
        .toBe("working");
      await new Promise((resolve) => setTimeout(resolve, 400));

      const updatedPayload = [
        "import { useState } from 'react';",
        "import { PaneFrame } from '../../ui/pane-frame';",
        "import { resolvePaneDrop } from './pane-drop';",
        "",
        "export function WorkbenchLayout({ layout, focusId }: WorkbenchLayoutProps) {",
        "  const [dragging, setDragging] = useState(null);",
        "  return (",
        '    <div className="workspace-grid" data-live="true">',
        "      <PaneFrame focused={focusId === 'a'} onDrop={() => resolvePaneDrop(layout, dragging)} />",
        "      <PaneFrame focused={focusId === 'b'} />",
        "    </div>",
        "  );",
        "}",
        "",
      ].join("\\n");
      core.sendLine(agentAddr, `write:workspace-layout.tsx:${updatedPayload}`);

      // Rail row displays live dot with canonical accessible name.
      await expect(row.getByRole("img", { name: "An agent is writing this file" })).toBeVisible({
        timeout: 6_000,
      });

      // Peek displays live status strip naming `claude`, refreshed content, and tinted lines 8-10.
      const strip = peek.locator('[data-slot="file-peek-strip"]');
      await expect(strip).toBeVisible({ timeout: 6_000 });
      await expect(strip).toContainText("claude is writing this file");
      await expect(strip).toContainText("Updated just now");
      await expect(peek.locator('[data-slot="file-peek-code"]')).toContainText("resolvePaneDrop");

      const tintedLines = peek.locator('[data-just-written="true"]');
      await expect
        .poll(
          async () =>
            tintedLines.evaluateAll((els) =>
              els.map((el) => Number(el.getAttribute("data-line-number"))),
            ),
          { timeout: 6_000 },
        )
        .toEqual([8, 9, 10]);

      // Optional design-review capture (FilePeek `peek=file` + DeskFiles `files=ready`, dark & light @ 1440x900 2x).
      const captureDir = process.env.SIGO_CAPTURE_DESIGN_DIR;
      if (captureDir) {
        mkdirSync(captureDir, { recursive: true });
        await page.evaluate(() => {
          document.documentElement.classList.add("dark");
        });
        await page.waitForTimeout(100);
        await page.screenshot({ path: join(captureDir, "FilePeek__peek-file.dark.impl.png") });
        await page.evaluate(() => {
          document.documentElement.classList.remove("dark");
        });
        await page.waitForTimeout(100);
        await page.screenshot({ path: join(captureDir, "FilePeek__peek-file.light.impl.png") });
        await page.evaluate(() => {
          document.documentElement.classList.add("dark");
        });
        // Close peek to capture DeskFiles `files=ready` with live dot visible (refresh write first so dot stays live).
        core.sendLine(agentAddr, `write:workspace-layout.tsx:${updatedPayload}`);
        await page.keyboard.press("Escape");
        await expect(peek).toHaveCount(0);
        await expect(row.getByRole("img", { name: "An agent is writing this file" })).toBeVisible({
          timeout: 6_000,
        });
        await page.waitForTimeout(100);
        await page.screenshot({ path: join(captureDir, "DeskFiles__files-ready.dark.impl.png") });
        await page.evaluate(() => {
          document.documentElement.classList.remove("dark");
        });
        await page.waitForTimeout(100);
        await page.screenshot({ path: join(captureDir, "DeskFiles__files-ready.light.impl.png") });
        await page.evaluate(() => {
          document.documentElement.classList.add("dark");
        });
        // Re-open peek so the expiry check below still verifies both rail & peek.
        await row.click();
        await expect(peek).toBeVisible();
      }

      // After 4 s without further writes, live dot, status strip, and line tinting all clear.
      await expect(row.getByRole("img", { name: "An agent is writing this file" })).toHaveCount(0, {
        timeout: 8_000,
      });
      await expect(peek.locator('[data-slot="file-peek-strip"]')).toHaveCount(0, {
        timeout: 4_000,
      });
      await expect(peek.locator('[data-just-written="true"]')).toHaveCount(0, {
        timeout: 4_000,
      });
    } finally {
      await context.close();
      await env?.dispose();
      core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

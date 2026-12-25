import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { hcRunReceiptSchema, layoutRpc } from "./core-fixture.ts";
import {
  launchNativeDesktop,
  layoutSnapshotSchema,
  type NativeDesktopSession,
} from "./desktop-native-fixture.ts";
import { chooseMenuItem, clickView, expectViewVisible, openMenuFrom } from "./desktop-native-ui.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";
import { writeProbeSpaces } from "./space-switch-probe-layout.ts";

// Native NSH Desktop Inbox & agent attention E2E parity suite (SIGO-1056, DP-058, ADR-0007, ADR-0087).
// Verifies against real isolated herdr-core (with raw PTY input-byte logs) and real Rust Host daemon:
// - live InboxService/StreamInbox loads agent rows incrementally with canonical states;
// - nested helper sub-agents nest under their parent row with accurate depth;
// - opening an Inbox item jumps to and focuses its pane (or opens Peek
//   when unplaced), marks it read, and leaks ZERO input bytes;
// - UI copy uses canonical agent states and never exposes `read-only` or `Run`.

const hc = process.env.SIGO_TEST_HC;

const PROBE = String.raw`
import os, sys, tty
def commands():
    if len(sys.argv) < 2:
        yield from sys.stdin
        return
    tty.setraw(0)
    with open(sys.argv[1], 'ab', buffering=0) as log:
        pending = bytearray()
        while data := os.read(0, 1):
            log.write(data)
            if data in (b'\r', b'\n'):
                yield pending.decode()
                pending.clear()
            else:
                pending.extend(data)
def report(fields): print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)
for line in commands():
    command = line.strip()
    if command == 'w': report('state=working:title=5pW055CG5o+Q5Lqk')
    elif command == 'b': report('state=blocked:kind=question')
    elif command == 'd': report('state=done')
    elif command == 'i': report('state=idle')
    elif command == 'q': sys.exit(0)
`;

/** What the sidebar draws (`SigoProjection.sidebarInbox()`). */
const sidebarSchema = z.object({
  needsYouCount: z.number(),
  entries: z.array(
    z.object({
      target: z.object({
        kind: z.literal("terminal"),
        environmentId: z.string(),
        coreId: z.string(),
        terminalId: z.string(),
      }),
      group: z.string(),
      state: z.string(),
      title: z.string(),
      parentTerminalId: z.string().nullable(),
      depth: z.number(),
      unread: z.boolean(),
    }),
  ),
});

const openedSchema = z.object({
  result: z.object({
    target: z.object({ kind: z.literal("terminal"), terminalId: z.string() }).nullable(),
    paneId: z.string(),
    isPeek: z.boolean(),
  }),
  layout: layoutSnapshotSchema,
});

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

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
  const run = (name: string, parent: string | null, ...command: string[]) =>
    hcRunReceiptSchema.parse(
      JSON.parse(
        core(
          "run",
          "--bg",
          ...(parent === null ? ["--no-parent"] : ["--parent", parent]),
          "--no-notify",
          "--name",
          name,
          ...command,
        ),
      ),
    ).address;
  const get = (address: string) =>
    JSON.parse(core("get", address, "--json")) as {
      status: { state: string } | null;
      status_ms: number | null;
      turn: number;
      parent: string | null;
      labels?: Record<string, string>;
    };
  writeFileSync(join(root, "probe.py"), PROBE);
  const probe = (name: string, parent: string | null, inputLog: string) =>
    run(name, parent, "python3", "-u", join(root, "probe.py"), inputLog);
  async function report(address: string, command: string, state: string) {
    core("keys", address, command, "enter");
    await expect.poll(() => get(address).status?.state, { timeout: 15_000 }).toBe(state);
  }
  return { core, get, probe, report };
}

test.setTimeout(120_000);

test("DP-058: native desktop loads Inbox agent rows from local Host daemon, and opening one jumps to and focuses its pane @desktop-native", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );
  const sigoBin = resolveSigoBin();
  test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core verification.");
  test.skip(!sigoBin, "Requires compiled Rust sigo binary.");

  const root = mkdtempSync("/tmp/sigo-n1056-inbox-");
  chmodSync(root, 0o700);
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const socket = join(root, "herdr-core", "default.sock");
  const { core, probe, report } = isolatedCore(root, socket);
  let started = false;
  let app: NativeDesktopSession | undefined;
  try {
    core("server", "start");
    started = true;

    const askLog = join(root, "ask-input.log");
    const busyLog = join(root, "busy-input.log");
    const doneLog = join(root, "done-input.log");
    writeFileSync(askLog, "");
    writeFileSync(busyLog, "");
    writeFileSync(doneLog, "");

    const ask = probe("desk-ask", null, askLog);
    const busy = probe("desk-busy", ask, busyLog);
    const done = probe("desk-done", null, doneLog);
    // Only `ask` and `done` are placed in Spaces; `busy` is an unplaced nested helper under `ask`.
    await writeProbeSpaces(socket, ["ask", "done"], [ask, done]);

    app = await launchNativeDesktop(root, {
      coreSocket: socket,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_MANAGE_HOST_DAEMON: "1",
      },
    });
    const desktop = app;

    await expect
      .poll(async () => (await desktop.client.layoutSnapshot()).connected, { timeout: 20_000 })
      .toBe(true);

    const getInbox = async () => sidebarSchema.parse(await desktop.client.call("inbox.sidebar"));
    const openEntry = async (terminalId: string) => {
      const entry = (await getInbox()).entries.find((e) => e.target.terminalId === terminalId);
      return openedSchema.parse(
        await desktop.client.call("inbox.openEntry", { target: entry!.target }),
      );
    };

    // Stream delivers live incremental Inbox updates when probes emit OSC 7501 status reports.
    await report(ask, "b", "blocked");
    await report(busy, "w", "working");
    await report(done, "w", "working");
    await report(done, "d", "done");

    await expect
      .poll(
        async () => {
          const snap = await getInbox();
          return {
            needsYou: snap.needsYouCount,
            titles: snap.entries.map((e) => e.title),
          };
        },
        { timeout: 20_000 },
      )
      .toEqual({
        needsYou: 1,
        titles: expect.arrayContaining(["desk-ask", "整理提交", "desk-done"]),
      });

    const liveSnap = await getInbox();
    const askEntry = liveSnap.entries.find((e) => e.target.terminalId === ask);
    const busyEntry = liveSnap.entries.find((e) => e.target.terminalId === busy);
    const doneEntry = liveSnap.entries.find((e) => e.target.terminalId === done);
    expect(askEntry).toBeDefined();
    expect(busyEntry).toBeDefined();
    expect(doneEntry).toBeDefined();
    expect(askEntry!.group).toBe("Needs you");
    expect(askEntry!.state).toBe("Needs you");
    expect(askEntry!.unread).toBe(true);
    expect(askEntry!.depth).toBe(0);
    // Nested helper hangs under `desk-ask` at depth 1 with canonical state `In progress`.
    expect(busyEntry!.parentTerminalId).toBe(ask);
    expect(busyEntry!.depth).toBe(1);
    expect(busyEntry!.state).toBe("In progress");
    expect(doneEntry!.state).toBe("Done");

    // Canonical terminology check: never expose `read-only` or `Run` in Inbox snapshots.
    const serialized = JSON.stringify(liveSnap);
    expect(serialized.toLowerCase()).not.toContain("read-only");
    for (const entry of liveSnap.entries) {
      expect(["Needs you", "In progress", "Done", "Idle", "Error"]).toContain(entry.state);
    }

    const readInputLogs = () => [
      readFileSync(askLog, "hex"),
      readFileSync(busyLog, "hex"),
      readFileSync(doneLog, "hex"),
    ];
    const beforeJump = readInputLogs();

    // Open unplaced helper `desk-busy` -> opens in Terminal Peek without leaking PTY bytes.
    const openedBusy = await openEntry(busy);
    expect(openedBusy.result.target?.terminalId).toBe(busy);
    expect(openedBusy.result.isPeek).toBe(true);
    expect(openedBusy.layout.peek.open).toBe(true);
    expect(openedBusy.layout.peek.terminalId).toBe(busy);

    // Opening `desk-ask` goes from the helper Peek to its Space pane, closes the Peek and marks it read.
    const jumpedToAsk = await openEntry(ask);
    expect(jumpedToAsk.result.isPeek).toBe(false);
    expect(jumpedToAsk.result.target?.terminalId).toBe(ask);
    expect(jumpedToAsk.layout.peek.open).toBe(false);
    const focusedAskPane = jumpedToAsk.layout.panes.find((p) => p.terminalId === ask && p.focused);
    expect(focusedAskPane).toBeDefined();
    expect(readInputLogs()).toEqual(beforeJump);
    await expect
      .poll(
        async () => (await getInbox()).entries.find((e) => e.target.terminalId === ask)?.unread,
        {
          timeout: 10_000,
        },
      )
      .toBe(false);

    // A second agent enters `Needs you`: opening goes from `desk-ask` (Space) to `desk-busy` (Peek) and back.
    await report(busy, "b", "blocked");
    await expect.poll(async () => (await getInbox()).needsYouCount, { timeout: 15_000 }).toBe(2);

    const beforeCycle = readInputLogs();
    const cycleToBusy = await openEntry(busy);
    expect(cycleToBusy.result.target?.terminalId).toBe(busy);
    expect(cycleToBusy.result.isPeek).toBe(true);
    expect(cycleToBusy.layout.peek.open).toBe(true);

    const cycleBackToAsk = await openEntry(ask);
    expect(cycleBackToAsk.result.target?.terminalId).toBe(ask);
    expect(cycleBackToAsk.result.isPeek).toBe(false);
    expect(cycleBackToAsk.layout.peek.open).toBe(false);
    expect(readInputLogs()).toEqual(beforeCycle);
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        if (started) core("server", "stop");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("DU-018: showing a finished agent in the foreground window marks it read, a request stays unread @desktop-native", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );
  const sigoBin = resolveSigoBin();
  test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core verification.");
  test.skip(!sigoBin, "Requires compiled Rust sigo binary.");

  const root = mkdtempSync("/tmp/sigo-n1202-seen-");
  chmodSync(root, 0o700);
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const socket = join(root, "herdr-core", "default.sock");
  const { core, get, probe, report } = isolatedCore(root, socket);
  let started = false;
  let app: NativeDesktopSession | undefined;
  try {
    core("server", "start");
    started = true;

    const askLog = join(root, "ask-input.log");
    const doneLog = join(root, "done-input.log");
    writeFileSync(askLog, "");
    writeFileSync(doneLog, "");
    const ask = probe("seen-ask", null, askLog);
    const done = probe("seen-done", null, doneLog);
    const tab = (id: string, terminal: string) => ({
      id: `${id}-tab`,
      name: id,
      root: { type: "block", id: `${id}-pane`, content: { terminal } },
    });
    const { version } = (await layoutRpc(socket, "doc.get")).result;
    await layoutRpc(socket, "doc.set", {
      version,
      value: {
        spaces: [
          { id: "seen", name: "seen", folder: "", tabs: [tab("ask", ask), tab("done", done)] },
        ],
      },
    });

    app = await launchNativeDesktop(root, {
      coreSocket: socket,
      env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
    });
    const { client } = app;
    await expect
      .poll(async () => (await client.layoutSnapshot()).connected, { timeout: 20_000 })
      .toBe(true);

    const entryOf = async (terminalId: string) => {
      const inbox = sidebarSchema.parse(await client.call("inbox.sidebar"));
      const entry = inbox.entries.find(({ target }) => target.terminalId === terminalId);
      return entry && { group: entry.group, unread: entry.unread };
    };
    const showTab = async (id: string) => {
      await client.layoutDispatchIntent({ type: "selectTab", tabId: `${id}-tab` });
      await expect
        .poll(async () =>
          (await client.layoutSnapshot()).panes.some(
            (pane) => pane.paneId === `${id}-pane` && pane.visible,
          ),
        )
        .toBe(true);
    };
    const finishTurn = async () => {
      await report(done, "w", "working");
      await report(done, "d", "done");
      await expect
        .poll(() => entryOf(done), { timeout: 15_000 })
        .toEqual({ group: "Done", unread: true });
    };
    const expectSeen = async () => {
      await expect
        .poll(() => entryOf(done), { timeout: 2_000, intervals: [100] })
        .toEqual({ group: "Idle", unread: false });
      await expect
        .poll(
          () => {
            const { labels, turn } = get(done);
            return labels?.["herdr.seen"] === String(turn);
          },
          { timeout: 2_000 },
        )
        .toBe(true);
      // The agent still reports `done`; the update that the label causes must not bring it back.
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect(await entryOf(done)).toEqual({ group: "Idle", unread: false });
    };

    await client.windowSetForeground(true);
    await showTab("ask");
    await report(ask, "b", "blocked");
    await finishTurn();

    // Only the Tab changes; no Inbox call.
    await showTab("done");
    await expectSeen();

    // A window in the background shows the next turn to nobody.
    await showTab("ask");
    await finishTurn();
    await client.windowSetForeground(false);
    await showTab("done");
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(await entryOf(done)).toEqual({ group: "Done", unread: true });
    await client.windowSetForeground(true);
    await expectSeen();

    // The request was on screen in the foreground, and still waits for an answer.
    await showTab("ask");
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(await entryOf(ask)).toEqual({ group: "Needs you", unread: true });
    expect(readFileSync(askLog, "utf8")).toBe("b\r");
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        if (started) core("server", "stop");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("a click on a Space leaves the Peek for its terminal, and deleting the agent closes its Peek @desktop-native", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );
  const sigoBin = resolveSigoBin();
  test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core verification.");
  test.skip(!sigoBin, "Requires compiled Rust sigo binary.");

  const root = mkdtempSync("/tmp/sigo-leave-peek-");
  chmodSync(root, 0o700);
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const socket = join(root, "herdr-core", "default.sock");
  const { core, probe, report } = isolatedCore(root, socket);
  let started = false;
  let app: NativeDesktopSession | undefined;
  try {
    core("server", "start");
    started = true;

    const log = (name: string) => join(root, `${name}.log`);
    const start = (name: string) => {
      writeFileSync(log(name), "");
      return probe(name, null, log(name));
    };
    const near = start("near");
    const far = start("far");
    // No tab shows this agent, so a click on it opens a Peek.
    const loose = start("loose");
    await writeProbeSpaces(socket, ["near", "far"], [near, far]);
    app = await launchNativeDesktop(root, {
      coreSocket: socket,
      env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
    });
    const { client } = app;
    await report(loose, "w", "working");
    await report(loose, "d", "done");

    await expect
      .poll(async () => (await client.layoutSnapshot()).activeSpaceId, { timeout: 20_000 })
      .toBe("near");
    const { environmentId } = (await client.daemonHello()).daemon!;
    const { coreId } = await client.layoutSnapshot();
    const spaceRow = (id: string) => `sidebar-row-space:${environmentId}:${coreId}:${id}`;
    const agentRow = `sidebar-row-agent:terminal:${environmentId}:${coreId}:${loose}`;
    const front = async () => {
      const { activeSpaceId, peek } = await client.layoutSnapshot();
      return { space: activeSpaceId, peek: peek.open ? peek.terminalId : null };
    };
    // Presses a real key in the terminal that must hold the keyboard.
    const type = async (paneId: string, text: string, keyCode: number) => {
      await expect
        .poll(
          () =>
            client.call("test.window.keyDown", {
              windowPaneId: paneId,
              expectedPaneId: paneId,
              text,
              keyCode,
            }),
          { message: `${paneId} has the keyboard`, timeout: 10_000 },
        )
        .toEqual({ firstResponderPaneId: paneId });
    };
    const openPeek = async (space: string) => {
      await clickView(client, agentRow);
      await expect.poll(front).toEqual({ space, peek: loose });
      await expectViewVisible(client, "terminal-peek-dialog");
    };

    // The Space in front: only the Peek was between its terminal and the click.
    await openPeek("near");
    await clickView(client, spaceRow("near"));
    await expect.poll(front).toEqual({ space: "near", peek: null });
    await type("near-pane", "k", 40);
    await expect.poll(() => readFileSync(log("near"), "utf8")).toBe("k");

    // Another Space, after typing in the Peek: one click is enough. The agent was seen, so it is
    // idle and folded away.
    await clickView(client, "sidebar-fold-group:without-tab");
    await openPeek("near");
    const before = readFileSync(log("loose"), "utf8");
    await type("__sigo_peek__", "k", 40);
    await expect.poll(() => readFileSync(log("loose"), "utf8")).toBe(`${before}k`);
    await expect
      .poll(async () => (await client.layoutSnapshot()).peek.controlMode)
      .toBe("Controlled");
    await clickView(client, spaceRow("far"));
    await expect.poll(front).toEqual({ space: "far", peek: null });
    await type("far-pane", "k", 40);
    await expect.poll(() => readFileSync(log("far"), "utf8")).toBe("k");

    // Deleting the agent takes its Peek away too.
    await openPeek("far");
    await openMenuFrom(client, agentRow, "right");
    await chooseMenuItem(client, "Delete…");
    // A new dialog ignores a click in its first frames.
    await expect(async () => {
      await clickView(client, "question-confirm");
      await expect.poll(front, { timeout: 3_000 }).toEqual({ space: "far", peek: null });
    }).toPass({ timeout: 20_000 });
    expect(core("ls", "--all")).not.toContain('"name":"loose"');
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        if (started) core("server", "stop");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

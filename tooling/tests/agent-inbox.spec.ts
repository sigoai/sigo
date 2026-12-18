import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  applyInboxEvent,
  inboxEventSchema,
  type InboxEntry,
  type TerminalInbox,
} from "../../contexts/terminals/src/contract.ts";
import {
  startLocalEnvironment,
  type LocalEnvironment,
  type LocalOwnerFetch,
} from "./local-environment.ts";

// Inbox stream against a real isolated core: probe reports OSC 7501 via stdin commands, and at every step Inbox stream entries
// match `hc get` field by field; unreported terminals appear only in the fallback list; child terminals carry parent references; and state recovers from a fresh snapshot after core restart.
// Environment is `sigo start` Local workbench; Node reads Inbox as Local owner (exchanging local credential for cookie, ADR-0014);
// Trusted device access to the same Inbox endpoints via Relay is covered by workbench-contract tests.

/** Group mapping table from Section 0 of the domain model (independent source of expectations). */
const GROUPS: Record<string, string> = {
  blocked: "attention",
  error: "attention",
  working: "active",
  done: "done",
  idle: "idle",
};

const PROBE = String.raw`
import base64, subprocess, sys
hc = sys.argv[1]
b = lambda text: base64.b64encode(text.encode()).decode()
def report(fields): print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)
for line in sys.stdin:
    command = line.strip()
    if command == 'w': report('state=working:progress=40:title=' + b('整理提交'))
    elif command == 'b': report('state=blocked:app=claude:kind=question:msg=' + b('要继续推送吗？'))
    elif command == 'd': report('state=done')
    elif command == 'i': report('state=idle')
    elif command == 'e': report('state=error')
    elif command == 'c':
        subprocess.run([hc, 'run', '--bg', '--no-notify', '--name', 'helper', 'python3', '-u', '-c',
            "import time; print('\\x1b]7501;state=working\\x1b\\\\', end='', flush=True); time.sleep(600)"],
            check=True, stdout=subprocess.DEVNULL)
    elif command == 'x': break
`;

interface CoreTerminal {
  address: string;
  name: string | null;
  title: string;
  state: string;
  reported: boolean;
  status: {
    state: string;
    app?: string;
    kind?: string | null;
    msg?: string;
    title?: string;
    progress?: number | null;
  } | null;
  status_ms: number | null;
  created_ms: number;
  turn: number;
  parent: string | null;
  foreground: { cwd: string } | null;
}

/** Map herdr-core OSC 7501 states to canonical Sigo AgentState values. */
const AGENT_STATES: Record<string, string> = {
  blocked: "needs_you",
  error: "error",
  working: "in_progress",
  done: "done",
  idle: "idle",
};

/** Build expected entry from `hc get` matching ticket field semantics. */
function expectedEntry(coreId: string, terminal: CoreTerminal) {
  const reference = { environmentId: expect.any(String), coreId, terminalId: terminal.address };
  const status = terminal.status;
  const group = status ? GROUPS[status.state] : "idle";
  return {
    reference,
    group,
    state: status ? AGENT_STATES[status.state] : null,
    title: status?.title || terminal.name || terminal.title || terminal.address,
    agent: status?.app ?? null,
    kind: status?.kind ?? null,
    message: status?.msg ?? null,
    progress: status?.progress ?? null,
    since: terminal.status_ms,
    turn: terminal.turn,
    parent: terminal.parent ? { ...reference, terminalId: terminal.parent } : null,
    // `hc run --bg` terminals occupy no pane in the shared layout, so Host daemon marks them detached (9948a2ab).
    detached: true,
    cwd: terminal.foreground?.cwd ?? null,
    request:
      status?.state === "blocked"
        ? {
            reference,
            createdAt: terminal.created_ms,
            turn: terminal.turn,
            blockedAt: terminal.status_ms,
          }
        : null,
    createdAt: terminal.created_ms,
    // Idle agents have nothing left to see, so they count as read (aligned with Herdr's seen state in 9948a2ab).
    mark: { read: group === "idle", snoozedUntil: null, remindedAt: null, muted: false },
  };
}

/** Follow an Inbox stream (NDJSON) in the background so the latest Inbox can be inspected at any time. */
async function followInbox(owner: LocalOwnerFetch) {
  const controller = new AbortController();
  const response = await owner("/api/inbox/stream", {}, controller.signal);
  expect(response.status).toBe(200);
  const state: { inbox: TerminalInbox | undefined; ended: boolean } = {
    inbox: undefined,
    ended: false,
  };
  void (async () => {
    try {
      const decoder = new TextDecoder();
      let pending = "";
      for await (const chunk of response.body!) {
        pending += decoder.decode(chunk, { stream: true });
        for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          if (line.trim())
            state.inbox = applyInboxEvent(state.inbox, inboxEventSchema.parse(JSON.parse(line)));
        }
      }
    } catch {
      // Stream closed or disconnected; signaled via `ended`.
    } finally {
      state.ended = true;
    }
  })();
  return { state, close: () => controller.abort() };
}

test("Inbox 流随探针五种状态与 hc get 逐字段一致，并在 core 重启后从新快照恢复", async () => {
  test.setTimeout(240_000);
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "需要隔离的真实 hc");
  const root = mkdtempSync("/tmp/sigo-agent-inbox-");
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
  function core(...args: string[]) {
    return execFileSync(hc!, args, {
      env: environment,
      cwd: root,
      encoding: "utf8",
      timeout: 15_000,
    });
  }
  function get(address: string): CoreTerminal {
    return JSON.parse(core("get", address, "--json")) as CoreTerminal;
  }
  writeFileSync(join(root, "probe.py"), PROBE);
  let local: LocalEnvironment | undefined;
  let coreStarted = false;
  try {
    core("server", "start");
    coreStarted = true;
    const run = (...args: string[]) =>
      (
        JSON.parse(core("run", "--bg", "--no-parent", "--no-notify", ...args)) as {
          address: string;
        }
      ).address;
    const probe = run("--name", "probe", "python3", "-u", join(root, "probe.py"), hc!);
    const plain = run("--name", "plain", "python3", "-c", "import time; time.sleep(600)");
    local = await startLocalEnvironment({ root, coreSocket: environment.HC_SOCKET });
    const owner = await local.owner();
    await expect.poll(async () => (await owner("/api/inbox")).status).toBe(200);
    let follower = await followInbox(owner);

    // No reported terminals yet: falls back to the live terminal list containing both terminals.
    await expect
      .poll(() => follower.state.inbox?.fallback?.map(({ title }) => title).sort())
      .toEqual(["plain", "probe"]);
    expect(follower.state.inbox?.entries).toEqual([]);
    const coreId = follower.state.inbox!.fallback![0]!.reference.coreId;

    const entryOf = (address: string) =>
      follower.state.inbox?.entries.find((entry) => entry.reference.terminalId === address);
    /** Re-read `hc get` until the stream entry matches it field by field. */
    const matchesCore = async (address: string, present = true) => {
      if (present) await expect.poll(() => entryOf(address), { timeout: 10_000 }).toBeDefined();
      await expect(() => {
        const terminal = get(address);
        expect(entryOf(address)).toEqual(
          terminal.state === "live" && terminal.reported && terminal.foreground
            ? expectedEntry(coreId, terminal)
            : undefined,
        );
      }).toPass({ timeout: 10_000 });
    };
    for (const [command, state] of [
      ["w", "working"],
      ["b", "blocked"],
      ["d", "done"],
      ["i", "idle"],
      ["e", "error"],
    ] as const) {
      core("keys", probe, command, "enter");
      await expect.poll(() => get(probe).status?.state, { timeout: 15_000 }).toBe(state);
      await matchesCore(probe);
      const expected = expectedEntry(coreId, get(probe));
      expect(expected.group).toBe(GROUPS[state]);
      if (state === "working") expect(expected).toMatchObject({ title: "整理提交", progress: 40 });
      if (state === "blocked")
        expect(expected).toMatchObject({
          agent: "claude",
          kind: "question",
          message: "要继续推送吗？",
        });
      // Agent type comes from each report: when a report omits `app`, the entry shows no agent name.
      else expect(expected).toMatchObject({ agent: null });
      expect(follower.state.inbox?.fallback).toBeNull();
      // Unreported terminals never enter the Inbox.
      expect(entryOf(plain)).toBeUndefined();
    }

    // Child terminal started with the probe as parent: entry carries parent reference matching `hc get`.
    core("keys", probe, "c", "enter");
    let helper: string | undefined;
    await expect
      .poll(
        () => {
          const listed = JSON.parse(core("ls", "--json")) as { terminals: CoreTerminal[] };
          helper = listed.terminals.find(({ name }) => name === "helper")?.address;
          return helper && get(helper).status?.state;
        },
        { timeout: 15_000 },
      )
      .toBe("working");
    expect(get(helper!).parent).toBe(probe);
    await matchesCore(helper!);
    expect((entryOf(helper!) as InboxEntry).parent?.terminalId).toBe(probe);

    // Planned core restart (processes preserved): Host daemon reconnects to core and resyncs from its fresh snapshot (SIGO-261, e635c464),
    // so the open stream stays up and converges, and a new subscription reads the same entries.
    core("server", "restart");
    await expect
      .poll(
        async () => {
          return (await owner("/api/inbox")).status;
        },
        { timeout: 20_000 },
      )
      .toBe(200);
    const kept = follower;
    follower = await followInbox(owner);
    // Probe is in error ("Needs you") and helper is in working ("In progress"): group ordering is deterministic.
    await expect(() => {
      const expected = [expectedEntry(coreId, get(probe)), expectedEntry(coreId, get(helper!))];
      expect(kept.state.inbox?.entries).toEqual(expected);
      expect(follower.state.inbox?.entries).toEqual(expected);
    }).toPass({ timeout: 10_000 });
    expect(kept.state.ended).toBe(false);
    kept.close();

    // Probe exits: entry leaves Inbox, and stream keeps receiving deltas on the reconnected subscription.
    core("keys", probe, "x", "enter");
    await expect.poll(() => get(probe).state, { timeout: 15_000 }).toBe("finished");
    await expect.poll(() => entryOf(probe)).toBeUndefined();
    // Whether helper exits with its parent is decided by core; the entry stays consistent with `hc get`.
    await matchesCore(helper!, false);

    // Core stop and start: all old terminals finish, and the new snapshot contains only the new probe with no stale entries.
    // Host daemon keeps the open stream through the outage (SIGO-261, e635c464): both it and a new subscription converge on the new snapshot.
    core("server", "stop");
    coreStarted = false;
    core("server", "start");
    coreStarted = true;
    const next = run("--name", "probe-2", "python3", "-u", join(root, "probe.py"), hc!);
    core("keys", next, "b", "enter");
    await expect.poll(() => get(next).status?.state, { timeout: 15_000 }).toBe("blocked");
    await expect
      .poll(
        async () => {
          return (await owner("/api/inbox")).status;
        },
        { timeout: 20_000 },
      )
      .toBe(200);
    const survivor = follower;
    follower = await followInbox(owner);
    await expect(() => {
      const expected = [expectedEntry(coreId, get(next))];
      expect(survivor.state.inbox?.entries).toEqual(expected);
      expect(follower.state.inbox?.entries).toEqual(expected);
    }).toPass({ timeout: 15_000 });
    expect(survivor.state.ended).toBe(false);
    survivor.close();
    follower.close();
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (coreStarted) core("server", "stop");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { layoutRpc, waitForProcessesExit } from "./core-fixture.ts";
import {
  chatSnapshotSchema,
  FAKE_CLAUDE_SESSION_ID,
  NATIVE_CHAT_AGENT,
  NATIVE_CODEX_AGENT,
  setViewModeResultSchema,
  viewModeResultSchema,
} from "./desktop-native-chat-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { clickView } from "./desktop-native-ui.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Native NSH Desktop Chat view E2E suite (SIGO-1069, DP-079, ADR-0086, ADR-0087).
// Verifies against real isolated `herdr-core`, real Rust `sigo` Host daemon, and the packaged
// automation `.app`:
//   1. Per-device default-to-Terminal view preference (persisted locally across restart, unsynced).
//   2. Same-pane Terminal <-> Chat visibility toggle < 100 ms without unmounting `sigo.pane`.
//   3. Real-shape Claude transcript streaming over `ConversationsService/Channel` + code block.
//   4. Text selection & clipboard copy round-trip.
//   5. Hybrid permission routing (`InboxService/ReplyInbox` -> agent PTY confirmation).
//   6. ADR-0086 `Needs the terminal` (trust dialog), `Has draft` / `Replace and send`, and
//      `Unavailable` (non-agent terminal).
//   7. Host daemon SIGKILL + automatic restart survival (`DP-079`) with live post-restart append.

const hc = process.env.SIGO_TEST_HC;

const FIXTURE = new URL(
  "../../contexts/conversations/test/fixtures/claude-real-shape.jsonl",
  import.meta.url,
);

/** A noise PNG: 256 x 256 RGB does not compress, so it takes seven 32 KiB slices to upload. */
function noisePng(): Buffer {
  const side = 256;
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Array.from({ length: side }, () =>
    Buffer.concat([Buffer.from([0]), randomBytes(side * 3)]),
  );
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

test.describe("native NSH desktop Chat view @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let coreStarted = false;
  let coreEnv: Record<string, string | undefined> | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (coreStarted && hc && root && coreEnv) {
      try {
        execFileSync(hc, ["server", "stop"], { env: coreEnv, cwd: root, timeout: 10_000 });
      } catch {
        // The isolated core may already have exited.
      }
      coreStarted = false;
    }
    if (root) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  /** Starts an isolated core under a new temporary root, which `afterEach` stops and removes. */
  function startCore(prefix: string) {
    const home = mkdtempSync(prefix);
    root = home;
    chmodSync(home, 0o700);
    mkdirSync(join(home, "herdr-core"), { mode: 0o700 });
    mkdirSync(join(home, "bin"), { mode: 0o700 });
    const coreSocket = join(home, "herdr-core", "default.sock");
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      HC_SOCKET: coreSocket,
      XDG_RUNTIME_DIR: home,
      XDG_CONFIG_HOME: home,
      XDG_STATE_HOME: home,
      XDG_DATA_HOME: home,
      XDG_CACHE_HOME: home,
    };
    coreEnv = env;
    const core = (...args: string[]) =>
      execFileSync(hc!, args, { env, cwd: home, encoding: "utf8", timeout: 15_000 });
    core("server", "start");
    coreStarted = true;
    return { home, coreSocket, core };
  }

  /** Runs the Claude Code stand-in in its own terminal and returns its address. */
  function startClaude(core: (...args: string[]) => string, ...runOptions: string[]): string {
    const home = root!;
    writeFileSync(join(home, "bin", "native-chat-agent.py"), NATIVE_CHAT_AGENT);
    copyFileSync(FIXTURE, join(home, "fixture.jsonl"));
    const run = z.object({ address: z.string() });
    return run.parse(
      JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          "claude",
          ...runOptions,
          "python3",
          "-u",
          join(home, "bin", "native-chat-agent.py"),
          home,
          join(home, "fixture.jsonl"),
          FAKE_CLAUDE_SESSION_ID,
        ),
      ),
    ).address;
  }

  async function openPanes(
    coreSocket: string,
    panes: readonly { readonly id: string; readonly terminal: string }[],
  ): Promise<void> {
    const doc = (await layoutRpc(coreSocket, "doc.get")).result as { version: number };
    const children = panes.map(({ id, terminal }) => ({
      id,
      type: "block",
      content: { terminal },
    }));
    await layoutRpc(coreSocket, "doc.set", {
      version: doc.version,
      value: {
        spaces: [
          {
            id: "space-chat",
            name: "Chat",
            folder: root,
            tabs: [
              { id: "tab-chat", name: "Main", root: { type: "row", id: "row-chat", children } },
            ],
          },
        ],
      },
    });
  }

  /** What the Claude Code stand-in got as messages, from its own transcript. */
  function messagesTypedTo(home: string): unknown[] {
    const transcript = join(home, ".claude/projects/-work-app", `${FAKE_CLAUDE_SESSION_ID}.jsonl`);
    return readFileSync(transcript, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) =>
        z
          .looseObject({
            uuid: z.string().optional(),
            message: z.looseObject({ content: z.unknown() }).optional(),
          })
          .parse(JSON.parse(line)),
      )
      .filter((entry) => entry.uuid?.startsWith("typed-"))
      .map((entry) => entry.message?.content);
  }

  function launchDesktop(coreSocket: string, sigoBin: string): Promise<NativeDesktopSession> {
    const home = root!;
    return launchNativeDesktop(home, {
      coreSocket,
      env: { HOME: home, SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
    });
  }

  test("DP-079: native Chat view toggles < 100ms, streams transcript, copies text, routes hybrid permissions, handles ADR-0086 fallback states, and survives Host daemon restart", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core verification.");
    test.skip(
      !sigoBin,
      "Requires compiled Rust sigo binary (target/debug/sigo or target/release/sigo).",
    );
    test.setTimeout(180_000);

    const { home, coreSocket, core } = startCore("/tmp/sigo-n1069-");
    writeFileSync(join(home, "bin", "native-codex-agent.py"), NATIVE_CODEX_AGENT);

    const claude = startClaude(core);
    const codex = (
      JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          "codex",
          "python3",
          "-u",
          join(home, "bin", "native-codex-agent.py"),
          home,
          "--no-daemon",
        ),
      ) as { address: string }
    ).address;
    const plain = (
      JSON.parse(
        core("run", "--bg", "--no-parent", "--no-notify", "--name", "plain", "/bin/sleep", "600"),
      ) as { address: string }
    ).address;

    await openPanes(coreSocket, [
      { id: "pane-claude", terminal: claude },
      { id: "pane-codex", terminal: codex },
      { id: "pane-plain", terminal: plain },
    ]);
    session = await launchDesktop(coreSocket, sigoBin!);

    const health = await session.client.health();
    expect(health.capabilities).toContain("chat");

    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 25_000 })
      .toBe("connected");
    await expect
      .poll(
        async () => {
          const snap = await session!.client.snapshot();
          return (
            snap.panes.some((p) => p.paneId === "pane-claude") &&
            snap.panes.some((p) => p.paneId === "pane-codex") &&
            snap.panes.some((p) => p.paneId === "pane-plain")
          );
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    // 1. Desktop defaults to Terminal view per ADR-0086.
    const initialMode = viewModeResultSchema.parse(
      await session.client.call("chat.getViewMode", { paneId: "pane-claude" }),
    );
    expect(initialMode.mode).toBe("terminal");
    expect(initialMode.persisted).toBe(false);

    // Wait for native Metal pane surface to mount before measuring visibility toggles.
    await expect
      .poll(async () => (await session!.client.paneMetrics("pane-claude")).renderThreadAlive, {
        timeout: 15_000,
      })
      .toBe(true);

    // 2. Same-pane Terminal <-> Chat toggle latency < 100 ms without unmounting `sigo.pane`.
    const toggleTimesMs: number[] = [];
    for (let i = 0; i < 10; i++) {
      const targetMode = i % 2 === 0 ? "chat" : "terminal";
      const t0 = performance.now();
      const res = setViewModeResultSchema.parse(
        await session.client.call("chat.setViewMode", {
          paneId: "pane-claude",
          mode: targetMode,
        }),
      );
      const wallMs = performance.now() - t0;
      expect(res.mode).toBe(targetMode);
      expect(res.toggleElapsedMs).toBeLessThan(100);
      expect(wallMs).toBeLessThan(100);
      toggleTimesMs.push(res.toggleElapsedMs);

      const metrics = await session.client.paneMetrics("pane-claude");
      expect(metrics.renderThreadAlive).toBe(true);
      expect(metrics.visible).toBe(targetMode === "terminal");
    }
    console.log(
      "SIGO-1069 Terminal<->Chat toggle latency (ms):",
      JSON.stringify({
        n: toggleTimesMs.length,
        maxMs: Number(Math.max(...toggleTimesMs).toFixed(3)),
      }),
    );

    // Switch pane-claude to Chat view and open its native ConversationsService/Channel session.
    await session.client.call("chat.setViewMode", { paneId: "pane-claude", mode: "chat" });
    await session.client.call("chat.open", { paneId: "pane-claude" });

    // 3. Real-shape Claude transcript loads over ConversationsService/Channel.
    await expect
      .poll(
        async () => {
          const snap = chatSnapshotSchema.parse(
            await session!.client.call("chat.snapshot", { paneId: "pane-claude" }),
          );
          return (
            snap.status === "connected" &&
            snap.rows.some((r) => r.text.includes("[redacted user text]"))
          );
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    // 4. Streaming reply with Rust code block arrives live.
    core("keys", claude, "a", "enter");
    await expect
      .poll(
        async () => {
          const snap = chatSnapshotSchema.parse(
            await session!.client.call("chat.snapshot", { paneId: "pane-claude" }),
          );
          return (
            snap.stats.hasCodeBlock && snap.rows.some((r) => r.text.includes("appended reply #1"))
          );
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    // 5. Text selection & clipboard copy round-trip.
    const streamedSnap = chatSnapshotSchema.parse(
      await session.client.call("chat.snapshot", { paneId: "pane-claude" }),
    );
    const copiedRow = streamedSnap.rows.find((r) => r.text.includes("appended reply #1"));
    expect(copiedRow).toBeDefined();
    const copyRes = z
      .object({
        ok: z.boolean(),
        copiedLen: z.number(),
        readBack: z.string(),
        matched: z.boolean(),
      })
      .parse(await session.client.call("chat.copyText", { text: copiedRow!.text }));
    expect(copyRes.ok).toBe(true);
    expect(copyRes.matched).toBe(true);
    expect(copyRes.readBack).toContain("fn chat_ok()");

    // 6. Hybrid permission routing (`InboxService/ReplyInbox` -> agent receives "1").
    core("keys", claude, "b", "enter");
    await expect
      .poll(
        async () => {
          const snap = chatSnapshotSchema.parse(
            await session!.client.call("chat.snapshot", { paneId: "pane-claude" }),
          );
          return snap.activePermission !== null && !snap.activePermission.settled;
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    const permSnap = chatSnapshotSchema.parse(
      await session.client.call("chat.snapshot", { paneId: "pane-claude" }),
    );
    const answerRes = z.object({ status: z.string(), via: z.string() }).parse(
      await session.client.call("chat.answerPermission", {
        paneId: "pane-claude",
        entryId: permSnap.activePermission!.entryId,
        keys: ["1"],
        label: "1. Yes",
      }),
    );
    expect(answerRes.status).toBe("answered");
    expect(["inbox", "conversation"]).toContain(answerRes.via);

    await expect
      .poll(
        async () => {
          const snap = chatSnapshotSchema.parse(
            await session!.client.call("chat.snapshot", { paneId: "pane-claude" }),
          );
          return snap.rows.some((r) => r.text.includes("permission confirmed choice 1"));
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    // 7. ADR-0086 `Needs the terminal` (trust dialog detected on screen, cleared on prompt restore).
    core("keys", claude, "t", "enter");
    await expect
      .poll(
        async () => {
          const snap = chatSnapshotSchema.parse(
            await session!.client.call("chat.snapshot", { paneId: "pane-claude" }),
          );
          return (
            snap.composerState === "needs_terminal" && snap.needsTerminalReason === "trust_dialog"
          );
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    core("keys", claude, "r", "enter");
    await expect
      .poll(
        async () => {
          const snap = chatSnapshotSchema.parse(
            await session!.client.call("chat.snapshot", { paneId: "pane-claude" }),
          );
          return {
            composerState: snap.composerState,
            needsTerminalReason: snap.needsTerminalReason,
            activePermission: snap.activePermission?.entryId ?? null,
            activePermissionSettled: snap.activePermission?.settled ?? null,
            streaming: snap.streaming,
          };
        },
        { timeout: 20_000 },
      )
      .toEqual({
        composerState: "ready",
        needsTerminalReason: null,
        activePermission: null,
        activePermissionSettled: null,
        streaming: false,
      });

    // 8. ADR-0086 `Has draft` -> `Replace and send` protects unsent terminal input.
    core("keys", claude, "d", "enter");
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-claude")).text, {
        timeout: 15_000,
      })
      .toContain("unsent terminal draft");

    const draftRes = z.object({ outcome: z.unknown() }).parse(
      await session.client.call("chat.sendMessage", {
        paneId: "pane-claude",
        text: "from native chat",
        replaceDraft: false,
      }),
    );
    expect(draftRes.outcome).toMatchObject({ status: "has_draft" });

    const conflictSnap = chatSnapshotSchema.parse(
      await session.client.call("chat.snapshot", { paneId: "pane-claude" }),
    );
    expect(conflictSnap.draftConflict).toContain("unsent terminal draft");

    const replaceRes = z.object({ outcome: z.unknown() }).parse(
      await session.client.call("chat.sendMessage", {
        paneId: "pane-claude",
        text: "from native chat",
        replaceDraft: true,
      }),
    );
    expect(replaceRes.outcome).toEqual({ status: "sent" });

    await expect
      .poll(
        async () => {
          const snap = chatSnapshotSchema.parse(
            await session!.client.call("chat.snapshot", { paneId: "pane-claude" }),
          );
          return (
            snap.draftConflict === null &&
            snap.rows.some((r) => r.text.includes("from native chat"))
          );
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    // 9. ADR-0086 `Unavailable` state on non-agent terminal (`pane-plain`).
    await session.client.call("chat.open", { paneId: "pane-plain" });
    await expect
      .poll(
        async () => {
          const snap = chatSnapshotSchema.parse(
            await session!.client.call("chat.snapshot", { paneId: "pane-plain" }),
          );
          return snap.status === "unavailable" && snap.unavailableReason === "not_agent_terminal";
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    // 9b. Codex terminal: toggle Terminal <-> Chat, send message, answer permission,
    //     and confirm terminal grid output matches Chat view.
    const codexToggle = setViewModeResultSchema.parse(
      await session.client.call("chat.setViewMode", { paneId: "pane-codex", mode: "chat" }),
    );
    expect(codexToggle.mode).toBe("chat");
    expect(codexToggle.toggleElapsedMs).toBeLessThan(100);
    await session.client.call("chat.open", { paneId: "pane-codex" });

    await expect
      .poll(
        async () => {
          const snap = chatSnapshotSchema.parse(
            await session!.client.call("chat.snapshot", { paneId: "pane-codex" }),
          );
          return (
            snap.status === "connected" &&
            snap.rows.some((r) => r.text.includes("Codex ready for native Chat."))
          );
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    const codexSend = z.object({ outcome: z.unknown() }).parse(
      await session.client.call("chat.sendMessage", {
        paneId: "pane-codex",
        text: "hello codex native",
        replaceDraft: false,
      }),
    );
    expect(codexSend.outcome).toEqual({ status: "sent" });

    await expect
      .poll(
        async () => {
          const snap = chatSnapshotSchema.parse(
            await session!.client.call("chat.snapshot", { paneId: "pane-codex" }),
          );
          return snap.rows.some((r) => r.text.includes("codex echoed: hello codex native"));
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    // Trigger Codex permission prompt, answer from Chat, and confirm both Chat & Terminal match.
    core("keys", codex, "b", "enter");
    await expect
      .poll(
        async () => {
          const snap = chatSnapshotSchema.parse(
            await session!.client.call("chat.snapshot", { paneId: "pane-codex" }),
          );
          return snap.activePermission !== null && !snap.activePermission.settled;
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    const codexPermSnap = chatSnapshotSchema.parse(
      await session.client.call("chat.snapshot", { paneId: "pane-codex" }),
    );
    const codexAnswer = z.object({ status: z.string() }).parse(
      await session.client.call("chat.answerPermission", {
        paneId: "pane-codex",
        entryId: codexPermSnap.activePermission!.entryId,
        keys: ["1"],
        label: "1. Yes",
      }),
    );
    expect(codexAnswer.status).toBe("answered");
    await expect
      .poll(
        async () => {
          const snap = chatSnapshotSchema.parse(
            await session!.client.call("chat.snapshot", { paneId: "pane-codex" }),
          );
          return snap.rows.some((r) => r.text.includes("codex permission confirmed choice 1"));
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    await expect
      .poll(
        // The pane is narrow enough to wrap the line.
        async () => (await session!.client.paneGridText("pane-codex")).text.replaceAll("\n", ""),
        { timeout: 15_000 },
      )
      .toContain("codex permission confirmed choice 1");

    // 10. DP-079: Kill the managed Host daemon; Desktop restarts it and Chat automatically reopens
    //     over a fresh channel and receives post-restart appended replies.
    const statusBefore = await session.client.daemonStatus();
    const beforePid = statusBefore.daemon?.pid ?? 0;
    expect(beforePid).toBeGreaterThan(0);

    process.kill(beforePid, "SIGKILL");
    await waitForProcessesExit([beforePid], "managed host daemon SIGKILL");

    await expect
      .poll(
        async () => {
          try {
            const st = await session!.client.daemonStatus();
            const pid = st.daemon?.pid ?? 0;
            return pid > 0 && pid !== beforePid ? pid : 0;
          } catch {
            return 0;
          }
        },
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);

    await expect
      .poll(
        async () => {
          const snap = chatSnapshotSchema.parse(
            await session!.client.call("chat.snapshot", { paneId: "pane-claude" }),
          );
          return (
            snap.status === "connected" &&
            snap.reopenCount >= 1 &&
            snap.rows.some((r) => r.text.includes("[redacted user text]"))
          );
        },
        { timeout: 30_000 },
      )
      .toBe(true);

    core("keys", claude, "a", "enter");
    await expect
      .poll(
        async () => {
          const snap = chatSnapshotSchema.parse(
            await session!.client.call("chat.snapshot", { paneId: "pane-claude" }),
          );
          return snap.rows.some((r) => r.text.includes("appended reply #2"));
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    // 11. Per-device view preference persists across Desktop restart while unseen terminals default to Terminal.
    await session.close();
    session = undefined;

    session = await launchDesktop(coreSocket, sigoBin!);
    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 25_000 })
      .toBe("connected");

    const restoredClaude = viewModeResultSchema.parse(
      await session.client.call("chat.getViewMode", { terminalId: claude }),
    );
    expect(restoredClaude.mode).toBe("chat");
    expect(restoredClaude.persisted).toBe(true);

    const unseenPlain = viewModeResultSchema.parse(
      await session.client.call("chat.getViewMode", { terminalId: plain }),
    );
    expect(unseenPlain.mode).toBe("terminal");
    expect(unseenPlain.persisted).toBe(false);
  });

  test("SIGO-1219: a Stop the agent ignores says so in the conversation and opens the terminal", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core verification.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    const { coreSocket, core } = startCore("/tmp/sigo-n1219-");
    // The pane shows Chat only for a terminal that carries this label.
    const claude = startClaude(core, "--label", "sigo.chat-bridge=1");
    await openPanes(coreSocket, [{ id: "pane-claude", terminal: claude }]);
    session = await launchDesktop(coreSocket, sigoBin!);
    const { client } = session;
    const labelOf = async (testId: string) =>
      z
        .object({ label: z.string().nullable() })
        .parse(await client.call("test.window.elementLabel", { testId })).label;
    const clicked = async (testId: string) =>
      z
        .object({ clicked: z.boolean() })
        .parse(await client.call("test.window.clickElement", { testId })).clicked;

    // Chat opens over a mounted terminal, as a user switches to it.
    await expect
      .poll(
        () =>
          client.paneMetrics("pane-claude").then(
            (metrics) => metrics.renderThreadAlive,
            () => false,
          ),
        { timeout: 25_000 },
      )
      .toBe(true);
    await client.call("chat.setViewMode", { paneId: "pane-claude", mode: "chat" });
    // The stand-in reports it is working and ignores the stop key.
    core("keys", claude, "w", "enter");

    await expect.poll(() => clicked("chat-composer-stop"), { timeout: 25_000 }).toBe(true);
    await expect
      .poll(() => labelOf("chat-notice"), { timeout: 15_000 })
      .toBe("Stop did not take effect. The agent is still working.");
    expect(await labelOf("chat-notice-action")).toBe("Open terminal");
    const snap = chatSnapshotSchema.parse(
      await client.call("chat.snapshot", { paneId: "pane-claude" }),
    );
    expect(snap.rows.length).toBeGreaterThan(0);

    expect(await clicked("chat-notice-action")).toBe(true);
    await expect
      .poll(async () => (await client.paneMetrics("pane-claude")).visible, { timeout: 10_000 })
      .toBe(true);
  });

  test("SIGO-1226: Chat shows a usage ring with the limits the agent reported to the Host", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core verification.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    const { home, coreSocket, core } = startCore("/tmp/sigo-n1226-");
    // What Sigo's status line saves when Claude Code reports: the time, then its input. The second
    // window has reset, so its 90% no longer counts.
    const now = Math.floor(Date.now() / 1000);
    mkdirSync(join(home, ".sigo", "agent-limits"), { recursive: true });
    writeFileSync(
      join(home, ".sigo", "agent-limits", "claude-code.json"),
      `${now - 120}\n${JSON.stringify({
        rate_limits: {
          five_hour: { used_percentage: 37, resets_at: now + 3600 },
          seven_day: { used_percentage: 90, resets_at: now - 60 },
        },
      })}\n`,
    );
    const claude = startClaude(core, "--label", "sigo.chat-bridge=1");
    await openPanes(coreSocket, [{ id: "pane-claude", terminal: claude }]);
    session = await launchDesktop(coreSocket, sigoBin!);
    const { client } = session;

    await expect
      .poll(
        () =>
          client.paneMetrics("pane-claude").then(
            (metrics) => metrics.renderThreadAlive,
            () => false,
          ),
        { timeout: 25_000 },
      )
      .toBe(true);
    await client.call("chat.setViewMode", { paneId: "pane-claude", mode: "chat" });
    await expect
      .poll(
        async () =>
          z
            .object({ label: z.string().nullable() })
            .parse(await client.call("test.window.elementLabel", { testId: "chat-usage-ring" }))
            .label,
        { timeout: 25_000 },
      )
      .toBe("Usage: 5-hour 37%, weekly 0%");
  });

  test("SIGO-1199: images pasted into the message field reach the agent as files on its computer", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core verification.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    const { home, coreSocket, core } = startCore("/tmp/sigo-n1199-");
    const claude = startClaude(core, "--label", "sigo.chat-bridge=1");
    await openPanes(coreSocket, [{ id: "pane-claude", terminal: claude }]);
    session = await launchDesktop(coreSocket, sigoBin!);
    const { client } = session;
    const labelOf = async (testId: string) =>
      z
        .object({ label: z.string().nullable() })
        .parse(await client.call("test.window.elementLabel", { testId })).label;
    const clicked = async (testId: string) =>
      z
        .object({ clicked: z.boolean() })
        .parse(await client.call("test.window.clickElement", { testId })).clicked;
    const paste = async (content: Record<string, string>) =>
      z
        .object({ pasted: z.boolean() })
        .parse(
          await client.call("test.window.paste", { testId: "chat-composer-input", ...content }),
        ).pasted;

    await expect
      .poll(
        () =>
          client.paneMetrics("pane-claude").then(
            (metrics) => metrics.renderThreadAlive,
            () => false,
          ),
        { timeout: 25_000 },
      )
      .toBe(true);
    await client.call("chat.setViewMode", { paneId: "pane-claude", mode: "chat" });

    // A screenshot, then an image file copied in Finder.
    const images = [noisePng(), noisePng()];
    const files = images.map((bytes, index) => {
      const path = join(home, `shot ${index + 1}.png`);
      writeFileSync(path, bytes);
      expect(bytes.length).toBeGreaterThan(6 * 32 * 1024);
      return path;
    });
    await expect.poll(() => paste({ pngPath: files[0]! }), { timeout: 25_000 }).toBe(true);
    await expect.poll(() => labelOf("chat-attachment-1"), { timeout: 20_000 }).toBe("Picture 1");
    expect(await paste({ filePath: files[1]! })).toBe(true);
    await expect.poll(() => labelOf("chat-attachment-2"), { timeout: 20_000 }).toBe("Picture 2");
    expect(await paste({ text: "compare these" })).toBe(true);
    await expect
      .poll(
        async () => {
          await clicked("chat-composer-send");
          return labelOf("chat-attachment-1");
        },
        { timeout: 20_000 },
      )
      .toBe(null);

    // The agent's own transcript: the saved paths first, then the words.
    const typedMessages = () => messagesTypedTo(home);
    await expect.poll(() => typedMessages().length, { timeout: 20_000 }).toBe(1);
    const message = z.string().parse(typedMessages()[0]);
    const saved = /^'([^']+)' '([^']+)' compare these$/u.exec(message);
    expect(saved, message).not.toBeNull();
    expect(readFileSync(saved![1]!).equals(images[0]!)).toBe(true);
    expect(readFileSync(saved![2]!).equals(images[1]!)).toBe(true);

    // The bubble names the images instead of their paths.
    const sentRow = async () =>
      chatSnapshotSchema
        .parse(await client.call("chat.snapshot", { paneId: "pane-claude" }))
        .rows.find((row) => row.text === message);
    await expect.poll(sentRow, { timeout: 20_000 }).toBeDefined();
    const row = (await sentRow())!;
    await expect
      .poll(() => labelOf(`chat-message-images-${row.id}`), { timeout: 10_000 })
      .toBe("Picture 1, Picture 2");
  });

  test("SIGO-1228: Tab in the empty message field takes the agent's suggestion, and Return sends it", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core verification.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    const { home, coreSocket, core } = startCore("/tmp/sigo-n1228-");
    const claude = startClaude(core, "--label", "sigo.chat-bridge=1");
    await openPanes(coreSocket, [{ id: "pane-claude", terminal: claude }]);
    session = await launchDesktop(coreSocket, sigoBin!);
    const { client } = session;
    await expect
      .poll(
        () =>
          client.paneMetrics("pane-claude").then(
            (metrics) => metrics.renderThreadAlive,
            () => false,
          ),
        { timeout: 25_000 },
      )
      .toBe(true);
    await client.call("chat.setViewMode", { paneId: "pane-claude", mode: "chat" });
    core("keys", claude, "n", "enter");

    /** Presses a key in the message field; it fails when the field does not have the keyboard. */
    const pressInField = async (text: string, keyCode: number) =>
      expect(
        await client.call("test.window.keyDown", {
          windowPaneId: "pane-claude",
          expectedPaneId: "textInput",
          text,
          keyCode,
          throughApplication: true,
        }),
      ).toEqual({ firstResponderPaneId: "textInput" });
    // Until the suggestion shows, Tab moves the focus on, so Return does not reach the field.
    await expect(async () => {
      await clickView(client, "chat-composer-input");
      await pressInField("\t", 48);
      await pressInField("\r", 36);
    }).toPass({ timeout: 60_000 });

    await expect.poll(() => messagesTypedTo(home), { timeout: 20_000 }).toEqual(["run the tests"]);
  });
});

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
  chatRefusalSchema,
  chatSnapshotSchema,
  FAKE_CLAUDE_SESSION_ID,
  NATIVE_CHAT_AGENT,
  NATIVE_CODEX_AGENT,
  type NativeChatRequest,
  setViewModeResultSchema,
  viewModeResultSchema,
} from "./desktop-native-chat-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { clickView } from "./desktop-native-ui.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Native NSH Desktop Chat view E2E suite (SIGO-1069, DP-079, ADR-0086, ADR-0087, ADR-0102).
// Verifies against real isolated `herdr-core`, real Rust `sigo` Host daemon, and the packaged
// automation `.app`:
//   1. Per-device default-to-Terminal view preference (persisted locally across restart, unsynced).
//   2. Same-pane Terminal <-> Chat visibility toggle < 100 ms without unmounting `sigo.pane`.
//   3. Real-shape Claude transcript as rows of the one Chat state, and a reply with a code block.
//   4. Clipboard copy round-trip.
//   5. A permission and the trust dialog answered in Chat, by the options the agent lists.
//   6. Text nobody sent in the terminal holds a message up until it is replaced, and a terminal
//      without an agent says that it has no Chat.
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
  function startClaude(core: (...args: string[]) => string, ...options: string[]): string {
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
          ...options,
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

  const chatOf = async (paneId: string) =>
    chatSnapshotSchema.parse(await session!.client.call("chat.snapshot", { paneId }));

  /** Waits until a row of the chat in `paneId` says `words`. */
  const says = (paneId: string, words: string) =>
    expect
      .poll(async () => (await chatOf(paneId)).rows.some(({ text }) => text.includes(words)), {
        timeout: 25_000,
      })
      .toBe(true);

  /** Waits until the agent asks something with an option named `option`, and returns the request. */
  async function asks(paneId: string, option: string): Promise<NativeChatRequest> {
    let request: NativeChatRequest | null = null;
    await expect
      .poll(
        async () => {
          ({ request } = await chatOf(paneId));
          return request?.questions[0]?.options.map(({ label }) => label) ?? [];
        },
        { timeout: 20_000 },
      )
      .toContain(option);
    return request!;
  }

  /** Answers the request with the option named `option`. */
  async function answer(paneId: string, request: NativeChatRequest, option: string) {
    const [question] = request.questions;
    const chosen = question?.options.find(({ label }) => label === option);
    return chatRefusalSchema.parse(
      await session!.client.call("chat.answer", {
        paneId,
        requestId: request.id,
        answers: [{ questionId: question?.id, optionIds: [chosen?.id], text: "" }],
      }),
    ).refusal;
  }

  const send = async (paneId: string, text: string, replaceDraft = false) =>
    chatRefusalSchema.parse(await session!.client.call("chat.send", { paneId, text, replaceDraft }))
      .refusal;

  function launchDesktop(coreSocket: string): Promise<NativeDesktopSession> {
    const home = root!;
    return launchNativeDesktop(home, {
      coreSocket,
      daemon: true,
      env: { HOME: home },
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
    session = await launchDesktop(coreSocket);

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

      // The switch waits for a tab that is being made ready out of sight at that moment (ADR-0111).
      await expect
        .poll(() => session!.client.paneMetrics("pane-claude"), { intervals: [10], timeout: 1_000 })
        .toMatchObject({ renderThreadAlive: true, visible: targetMode === "terminal" });
    }
    console.log(
      "SIGO-1069 Terminal<->Chat toggle latency (ms):",
      JSON.stringify({
        n: toggleTimesMs.length,
        maxMs: Number(Math.max(...toggleTimesMs).toFixed(3)),
      }),
    );

    // Switch pane-claude to Chat view and open its native `ChatService/Watch`.
    await session.client.call("chat.setViewMode", { paneId: "pane-claude", mode: "chat" });
    await session.client.call("chat.open", { paneId: "pane-claude" });

    // 3. The rows of the real-shape Claude transcript arrive.
    await says("pane-claude", "[redacted user text]");
    // They may be the rows kept from the toggles above, shown while the stream opens again.
    await expect
      .poll(async () => (await chatOf("pane-claude")).connection, { timeout: 25_000 })
      .toBe("live");

    // 4. A reply with a Rust code block arrives live.
    core("keys", claude, "a", "enter");
    await says("pane-claude", "appended reply #1");

    // 5. Clipboard copy round-trip.
    const { rows } = await chatOf("pane-claude");
    const copiedRow = rows.find((r) => r.text.includes("appended reply #1"));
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

    // 6. A permission is answered in Chat, and the agent receives "1".
    core("keys", claude, "b", "enter");
    const permission = await asks("pane-claude", "Yes");
    expect(await answer("pane-claude", permission, "Yes")).toBeNull();
    await says("pane-claude", "permission confirmed choice 1");
    // Answered once: the same request is not there any more.
    expect(await answer("pane-claude", permission, "Yes")).toMatchObject({ code: 1 });

    // 7. The trust dialog is a request like any other, and is gone with the dialog.
    core("keys", claude, "t", "enter");
    await asks("pane-claude", "Yes, proceed");
    core("keys", claude, "r", "enter");
    await expect
      .poll(async () => (await chatOf("pane-claude")).phase, { timeout: 20_000 })
      .toBe("idle");

    // 8. Text in the terminal that nobody sent holds a message up until it is replaced.
    core("keys", claude, "d", "enter");
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-claude")).text, {
        timeout: 15_000,
      })
      .toContain("unsent terminal draft");
    expect(await send("pane-claude", "from native chat")).toMatchObject({
      code: 2,
      draft: "unsent terminal draft",
    });
    expect(await send("pane-claude", "from native chat", true)).toBeNull();
    await says("pane-claude", "from native chat");

    // 9. A terminal without an agent has no Chat.
    await session.client.call("chat.open", { paneId: "pane-plain" });
    await expect
      .poll(async () => (await chatOf("pane-plain")).phase, { timeout: 20_000 })
      .toBe("unavailable");

    // 9b. Codex terminal: toggle Terminal <-> Chat, send message, answer permission,
    //     and confirm terminal grid output matches Chat view.
    const codexToggle = setViewModeResultSchema.parse(
      await session.client.call("chat.setViewMode", { paneId: "pane-codex", mode: "chat" }),
    );
    expect(codexToggle.mode).toBe("chat");
    expect(codexToggle.toggleElapsedMs).toBeLessThan(100);
    await session.client.call("chat.open", { paneId: "pane-codex" });
    await says("pane-codex", "Codex ready for native Chat.");

    expect(await send("pane-codex", "hello codex native")).toBeNull();
    await says("pane-codex", "codex echoed: hello codex native");

    // Trigger Codex permission prompt, answer from Chat, and confirm both Chat & Terminal match.
    core("keys", codex, "b", "enter");
    const codexPermission = await asks("pane-codex", "Yes, proceed");
    expect(codexPermission.command).toContain("cargo test --workspace");
    expect(await answer("pane-codex", codexPermission, "Yes, proceed")).toBeNull();
    await says("pane-codex", "codex permission confirmed choice 1");
    await expect
      .poll(
        // The pane is narrow enough to wrap the line.
        async () => (await session!.client.paneGridText("pane-codex")).text.replaceAll("\n", ""),
        { timeout: 15_000 },
      )
      .toContain("codex permission confirmed choice 1");

    // 10. DP-079: Kill the Host daemon; the service starts it again, and Chat watches the new one
    //     and receives post-restart appended replies.
    const statusBefore = await session.client.daemonStatus();
    const beforePid = statusBefore.daemon?.pid ?? 0;
    expect(beforePid).toBeGreaterThan(0);

    process.kill(beforePid, "SIGKILL");
    await waitForProcessesExit([beforePid], "host daemon SIGKILL");
    await session.startDaemon();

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

    core("keys", claude, "a", "enter");
    await says("pane-claude", "appended reply #2");
    await says("pane-claude", "[redacted user text]");

    // 11. Per-device view preference persists across Desktop restart while unseen terminals default to Terminal.
    await session.close();
    session = undefined;

    session = await launchDesktop(coreSocket);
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

  test("SIGO-1219: a Stop the agent ignores says so, and shows the agent's own keys", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core verification.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    const { coreSocket, core } = startCore("/tmp/sigo-n1219-");
    // Typed into a shell, not started by Sigo: Chat is offered all the same (ADR-0086).
    const claude = startClaude(core);
    await openPanes(coreSocket, [{ id: "pane-claude", terminal: claude }]);
    session = await launchDesktop(coreSocket);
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
    await expect
      .poll(() => clicked("pane-view-toggle-pane-claude"), { timeout: 25_000 })
      .toBe(true);
    // The stand-in reports it is working and ignores the stop key.
    core("keys", claude, "w", "enter");

    await expect.poll(() => clicked("chat-composer-stop"), { timeout: 25_000 }).toBe(true);
    // The panel is titled `Stop did not take effect`, over the agent's own screen and keys.
    await expect
      .poll(() => labelOf("chat-panel"), { timeout: 15_000 })
      .toBe("Claude Code shows this");
    const { phase, rows } = await chatOf("pane-claude");
    expect(phase).toBe("panel");
    expect(rows.length).toBeGreaterThan(0);
  });

  test("SIGO-1226: Chat shows a ring with the limits the agent reported to the Host", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core verification.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    const { home, coreSocket, core } = startCore("/tmp/sigo-n1226-");
    const token = "00000000-0000-4000-9000-000000000001";
    const claude = startClaude(core, "--label", `sigo.claude-chat=${token}`);
    await openPanes(coreSocket, [{ id: "pane-claude", terminal: claude }]);
    session = await launchDesktop(coreSocket);
    // What the status line of a Claude Code that Sigo launched saves: its input. The second window
    // has reset, so its 90% no longer counts.
    const now = Math.floor(Date.now() / 1000);
    const reports = join(home, "state", "codex-chat");
    mkdirSync(reports, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(reports, `claude-${token}.status.json`),
      JSON.stringify({
        rate_limits: {
          five_hour: { used_percentage: 37, resets_at: now + 3600 },
          seven_day: { used_percentage: 90, resets_at: now - 60 },
        },
      }),
    );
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
            .parse(await client.call("test.window.elementLabel", { testId: "chat-limits" })).label,
        { timeout: 25_000 },
      )
      .toBe("Limits: 5 hours 37%");
  });

  test("SIGO-1199: images pasted into the message field reach the agent as files on its computer", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core verification.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    const { home, coreSocket, core } = startCore("/tmp/sigo-n1199-");
    const claude = startClaude(core);
    await openPanes(coreSocket, [{ id: "pane-claude", terminal: claude }]);
    session = await launchDesktop(coreSocket);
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

    // The bubble shows the images above the words, not their paths.
    const row = async () =>
      (await chatOf("pane-claude")).rows.find(({ text }) => text === "compare these");
    await expect.poll(row, { timeout: 20_000 }).toBeDefined();
  });

  test("SIGO-1228: Tab in the empty message field takes the agent's suggestion, and Return sends it", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core verification.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    const { home, coreSocket, core } = startCore("/tmp/sigo-n1228-");
    const claude = startClaude(core);
    await openPanes(coreSocket, [{ id: "pane-claude", terminal: claude }]);
    session = await launchDesktop(coreSocket);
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

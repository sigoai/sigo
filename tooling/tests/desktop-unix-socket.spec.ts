import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";

import {
  accountLinkStatusSchema,
  coreLogSchema,
  corePowerReplySchema,
  coreSelectReplySchema,
  coreStateSchema,
  hostDaemonStatusSchema,
  localEnvironmentSchema,
} from "../../contexts/environment/src/contract.ts";
import {
  decodeDownstreamRecord,
  encodeTerminalRecords,
  TERMINAL_RECORDS_VERSION,
  TerminalRecordReader,
  type DownstreamRecord,
} from "../../contexts/terminals/src/contract.ts";
import { startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { compiledSigo, runHostDaemon } from "./host-daemon-fixture.ts";
import { isProtoTestBackend } from "./proto-backend/switch.ts";
import { startRustDesktopContract } from "./workbench-contract/desktop.ts";

// Desktop Unix socket proto lane smoke spec (SIGO-831, ADR-0072):
// Runs under `VITE_SIGO_DAEMON_PROTOCOL=proto` with `SIGO_TEST_CLI` pointing at the compiled Rust
// `sigo` executable. Verifies:
// 1. Desktop connects directly to the Rust daemon over its Unix domain socket without spawning an
//    in-process Electron utility Host daemon.
// 2. Renderer completes `hello`, `status`, and `diagnostics` over main's shared Unix socket mux
//    bridge, and `sigo-local://workbench/api/companion` reports the live Rust daemon PID.
// 3. Long `SIGO_STATE_DIR` paths exceeding `sun_path` limits use the short private fallback socket.
// 4. Restarting the Rust daemon triggers silent auto-reconnect with zero renderer disconnect events.
// 5. The `workbench-contract` Desktop adapter drives the Rust binary over the Unix socket.

const isProtoLane = isProtoTestBackend();
const rustCli = (() => {
  if (!isProtoLane) return undefined;
  try {
    return compiledSigo();
  } catch {
    return undefined;
  }
})();

interface DaemonBridgeHello {
  protocolVersion: number;
  appVersion: string;
  daemon?: { pid: number; environmentId: string; host: string };
}

interface DaemonBridgeStatus {
  daemon?: { pid: number; environmentId: string; host: string };
  linkState: string;
  workbenchOrigin: string;
}

interface DaemonBridgeDiagnostics {
  daemon?: { pid: number; environmentId: string; host: string };
}

interface RendererDesktopBridge {
  daemon?: {
    protocol: string;
    hello(): Promise<DaemonBridgeHello>;
    status(): Promise<DaemonBridgeStatus>;
    diagnostics(): Promise<DaemonBridgeDiagnostics>;
  };
  onHostDaemonChange(listener: (serving: boolean) => void): () => void;
}

function hostDaemonUtilityPids(electron: ElectronApplication) {
  return electron.evaluate(({ app }) =>
    app
      .getAppMetrics()
      .filter((metric) => metric.type === "Utility" && metric.name === "Sigo Host daemon")
      .map((metric) => metric.pid),
  );
}

test.describe("Desktop Rust Unix socket lane @desktop", () => {
  let root: string | undefined;
  let app: ElectronApplication | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;

  test.afterEach(async () => {
    await app?.close();
    await daemon?.stop();
    if (root) rmSync(root, { recursive: true, force: true });
    app = undefined;
    daemon = undefined;
    root = undefined;
  });

  test("connects to Rust daemon over Unix socket for hello, status, diagnostics, and reconnects silently on restart @desktop", async () => {
    test.skip(
      !isProtoLane || !rustCli || !existsSync(rustCli),
      "Requires Desktop proto build (VITE_SIGO_DAEMON_PROTOCOL=proto) and SIGO_TEST_CLI pointing at Rust sigo.",
    );
    test.setTimeout(60_000);

    root = mkdtempSync("/tmp/sigo-dproto-");
    chmodSync(root, 0o700);
    const stateDir = join(root, "state");
    mkdirSync(stateDir, { mode: 0o700 });
    const isolatedCoreSocket = join(root, "herdr-core", "default.sock");

    const daemonEnv = {
      PATH: process.env.PATH ?? "",
      HOME: root,
      SIGO_STATE_DIR: stateDir,
      HC_SOCKET: isolatedCoreSocket,
      SIGO_PORT: "0",
    };

    daemon = runHostDaemon(daemonEnv, 20_000, false, rustCli);
    const firstOrigin = await daemon.origin;
    const firstPid = daemon.pid;
    expect(firstPid).toBeGreaterThan(0);

    app = await launchDesktop(root, undefined, {
      manageDaemon: false,
      env: { SIGO_STATE_DIR: stateDir, HC_SOCKET: isolatedCoreSocket },
    });
    const window = await app.firstWindow();
    await window.waitForFunction(() =>
      Boolean(
        (globalThis as { desktopWorkbench?: RendererDesktopBridge }).desktopWorkbench?.daemon,
      ),
    );

    // Proto build must NOT spawn the legacy in-process Electron utility Host daemon.
    expect(await hostDaemonUtilityPids(app)).toEqual([]);

    const initial = await window.evaluate(async () => {
      const bridge = (globalThis as { desktopWorkbench?: RendererDesktopBridge }).desktopWorkbench;
      if (!bridge?.daemon) throw new Error("Missing desktopWorkbench.daemon bridge.");
      const disconnectEvents: boolean[] = [];
      Reflect.set(globalThis, "__sigoHostDaemonEvents", disconnectEvents);
      bridge.onHostDaemonChange((serving) => {
        disconnectEvents.push(serving);
      });
      const hello = await bridge.daemon.hello();
      const status = await bridge.daemon.status();
      const diagnostics = await bridge.daemon.diagnostics();
      const companionReply = await fetch("/api/companion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      return {
        protocol: bridge.daemon.protocol,
        hello,
        status,
        diagnostics,
        companionStatus: companionReply.status,
        companionBody: (await companionReply.json()) as unknown,
      };
    });

    expect(initial.protocol).toBe("proto");
    expect(initial.hello.protocolVersion).toBe(1);
    expect(initial.hello.daemon?.pid).toBe(firstPid);
    expect(initial.status.daemon?.pid).toBe(firstPid);
    expect(initial.status.workbenchOrigin).toBe(firstOrigin);
    expect(initial.status.linkState).toBe("not_linked");
    expect(initial.diagnostics.daemon?.pid).toBe(firstPid);
    expect(initial.companionStatus).toBe(200);
    expect(hostDaemonStatusSchema.parse(initial.companionBody).pid).toBe(firstPid);

    // Restart the Rust daemon on the same state directory: Desktop reconnects silently.
    await daemon.stop();
    daemon = runHostDaemon(daemonEnv, 20_000, false, rustCli);
    await daemon.origin;
    const secondPid = daemon.pid;
    expect(secondPid).toBeGreaterThan(0);
    expect(secondPid).not.toBe(firstPid);

    await expect
      .poll(
        async () =>
          window.evaluate(async () => {
            const bridge = (globalThis as { desktopWorkbench?: RendererDesktopBridge })
              .desktopWorkbench;
            const status = await bridge?.daemon?.status();
            return status?.daemon?.pid;
          }),
        { timeout: 15_000 },
      )
      .toBe(secondPid);

    const hostDaemonEvents = await window.evaluate(
      () => (Reflect.get(globalThis, "__sigoHostDaemonEvents") as boolean[]) ?? [],
    );
    expect(hostDaemonEvents).not.toContain(false);
  });

  test("connects via the short private fallback socket when SIGO_STATE_DIR exceeds sun_path ceiling @desktop", async () => {
    test.skip(
      !isProtoLane || !rustCli || !existsSync(rustCli),
      "Requires Desktop proto build (VITE_SIGO_DAEMON_PROTOCOL=proto) and SIGO_TEST_CLI pointing at Rust sigo.",
    );
    test.setTimeout(60_000);

    root = mkdtempSync("/tmp/sigo-dlong-");
    chmodSync(root, 0o700);
    const longStateDir = join(
      root,
      "very_long_state_segment_one_1234567890_abcdef",
      "very_long_state_segment_two_1234567890_abcdef",
      "state",
    );
    mkdirSync(longStateDir, { recursive: true, mode: 0o700 });
    chmodSync(longStateDir, 0o700);
    const isolatedCoreSocket = join(root, "herdr-core", "default.sock");

    daemon = runHostDaemon(
      {
        PATH: process.env.PATH ?? "",
        HOME: root,
        SIGO_STATE_DIR: longStateDir,
        HC_SOCKET: isolatedCoreSocket,
        SIGO_PORT: "0",
      },
      20_000,
      false,
      rustCli,
    );
    await daemon.origin;
    const pid = daemon.pid;

    app = await launchDesktop(root, undefined, {
      manageDaemon: false,
      env: { SIGO_STATE_DIR: longStateDir, HC_SOCKET: isolatedCoreSocket },
    });
    const window = await app.firstWindow();
    await window.waitForFunction(() =>
      Boolean(
        (globalThis as { desktopWorkbench?: RendererDesktopBridge }).desktopWorkbench?.daemon,
      ),
    );

    const reply = await window.evaluate(async () => {
      const bridge = (globalThis as { desktopWorkbench?: RendererDesktopBridge }).desktopWorkbench;
      if (!bridge?.daemon) throw new Error("Missing desktopWorkbench.daemon bridge.");
      return {
        hello: await bridge.daemon.hello(),
        status: await bridge.daemon.status(),
      };
    });

    expect(reply.hello.protocolVersion).toBe(1);
    expect(reply.hello.daemon?.pid).toBe(pid);
    expect(reply.status.daemon?.pid).toBe(pid);
  });

  test("workbench-contract Desktop adapter drives the Rust binary over the Unix socket @desktop", async () => {
    test.skip(
      !rustCli || !existsSync(rustCli),
      "Requires SIGO_TEST_CLI pointing at the compiled Rust sigo binary.",
    );
    test.setTimeout(30_000);

    root = mkdtempSync("/tmp/sigo-dcontract-");
    chmodSync(root, 0o700);
    const env = await startRustDesktopContract({
      root,
      core: { socketPath: join(root, "isolated-core.sock") },
      ...(rustCli && { executable: rustCli }),
    });
    try {
      expect(env.environmentId.length).toBeGreaterThan(0);
      const client = await env.client("desktop-rust-contract");

      const companion = await client.request("/api/companion");
      expect(companion.status).toBe(200);
      expect(hostDaemonStatusSchema.parse(companion.body).pid).toBeGreaterThan(0);

      const hello = await client.request("/api/protocol/hello");
      expect(hello.status).toBe(200);

      const localEnv = await client.request("/api/environment");
      expect(localEnv.status).toBe(200);
      expect((localEnv.body as { id?: string }).id).toBe(env.environmentId);

      for (const removed of ["/api/onboarding", "/api/onboarding/complete"]) {
        const reply = await client.request(removed);
        expect({ status: reply.status, body: reply.body }).toEqual({
          status: 404,
          body: { error: "not_found" },
        });
      }

      const oversized = await client.requestText("/api/companion", "x".repeat(70 * 1024));
      expect(oversized.status).toBe(413);
    } finally {
      await env.stop();
    }
  });

  test("manages multi-core discovery, persisted selection, connection log, power events, and local environment over Unix socket proto RPCs @desktop", async () => {
    test.skip(
      !isProtoLane || !rustCli || !existsSync(rustCli) || !process.env.SIGO_TEST_HC,
      "Requires Desktop proto build (VITE_SIGO_DAEMON_PROTOCOL=proto), SIGO_TEST_CLI, and SIGO_TEST_HC.",
    );
    test.setTimeout(90_000);

    root = mkdtempSync("/tmp/sigo-dcore-");
    chmodSync(root, 0o700);
    const stateDir = join(root, "state");
    mkdirSync(stateDir, { mode: 0o700 });
    const runtimeCoresDir = join(root, "herdr-core");
    mkdirSync(runtimeCoresDir, { mode: 0o700 });

    const coreA = await startCore(
      join(root, "core-a"),
      "core-a",
      join(runtimeCoresDir, "core-a.sock"),
    );
    const coreB = await startCore(
      join(root, "core-b"),
      "core-b",
      join(runtimeCoresDir, "core-b.sock"),
    );
    try {
      const daemonEnv = {
        PATH: process.env.PATH ?? "",
        HOME: root,
        XDG_RUNTIME_DIR: root,
        XDG_CONFIG_HOME: root,
        XDG_STATE_HOME: root,
        XDG_DATA_HOME: root,
        XDG_CACHE_HOME: root,
        SIGO_STATE_DIR: stateDir,
        SIGO_PORT: "0",
      };

      daemon = runHostDaemon(daemonEnv, 20_000, false, rustCli);
      await daemon.origin;

      app = await launchDesktop(root, undefined, {
        manageDaemon: false,
        env: { SIGO_STATE_DIR: stateDir },
      });
      const window = await app.firstWindow();
      await window.waitForFunction(() =>
        Boolean(
          (globalThis as { desktopWorkbench?: RendererDesktopBridge }).desktopWorkbench?.daemon,
        ),
      );

      const post = (path: string, body: unknown = {}) =>
        window.evaluate(
          async ({ targetPath, payload }) => {
            const response = await fetch(targetPath, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            });
            return { status: response.status, body: (await response.json()) as unknown };
          },
          { targetPath: path, payload: body },
        );

      const envReply = await post("/api/environment");
      expect(envReply.status).toBe(200);
      const localEnv = localEnvironmentSchema.parse(envReply.body);
      expect(localEnv.id.length).toBeGreaterThan(0);

      const linkReply = await post("/api/account/link/status");
      expect(linkReply.status).toBe(200);
      expect(accountLinkStatusSchema.parse(linkReply.body)).toEqual({ linked: null, login: null });

      const initialCoreReply = await post("/api/core");
      expect(initialCoreReply.status).toBe(200);
      const initialCore = coreStateSchema.parse(initialCoreReply.body);
      expect(initialCore.current.source.kind).toBe("scanned");
      expect(initialCore.current.state).toBe("reachable");
      expect(initialCore.candidates.map((c) => c.socket)).toEqual(
        expect.arrayContaining([coreA.socketPath, coreB.socketPath]),
      );

      const selectReply = await post("/api/core/select", { socket: coreB.socketPath });
      expect(selectReply.status).toBe(200);
      expect(coreSelectReplySchema.parse(selectReply.body)).toEqual({ outcome: "selected" });

      const invalidSelect = await post("/api/core/select", { socket: "relative.sock" });
      expect(invalidSelect.status).toBe(400);
      expect(invalidSelect.body).toEqual({ error: "invalid_request" });

      const powerSuspend = await post("/api/core/power", { event: "suspend", at: Date.now() });
      expect(powerSuspend.status).toBe(200);
      expect(corePowerReplySchema.parse(powerSuspend.body)).toEqual({
        ok: true,
        state: "suspended",
      });

      const powerResume = await post("/api/core/power", { event: "resume", at: Date.now() });
      expect(powerResume.status).toBe(200);
      expect(corePowerReplySchema.parse(powerResume.body)).toEqual({
        ok: true,
        state: "probing",
      });

      const logReply = await post("/api/core/log");
      expect(logReply.status).toBe(200);
      const logEntries = coreLogSchema.parse(logReply.body).entries;
      expect(
        logEntries.some(
          (entry) => entry.kind === "selected" && entry.detail.includes("core-b.sock"),
        ),
      ).toBe(true);
      expect(logEntries.some((entry) => entry.code === "power_suspend")).toBe(true);
      expect(logEntries.some((entry) => entry.code === "power_resume")).toBe(true);

      // Restart Rust daemon: saved core-b selection persists across restarts.
      await daemon.stop();
      daemon = runHostDaemon(daemonEnv, 20_000, false, rustCli);
      await daemon.origin;

      await expect
        .poll(
          async () => {
            const reply = await post("/api/core");
            if (reply.status !== 200) return undefined;
            const parsed = coreStateSchema.parse(reply.body);
            return `${parsed.current.source.kind}:${parsed.current.source.sockets.join(",")}`;
          },
          { timeout: 15_000 },
        )
        .toBe(`selected:${coreB.socketPath}`);
    } finally {
      await coreA.stop();
      await coreB.stop();
    }
  });

  test("streams rev-7 local terminal records over Desktop Unix socket mux with takeover, CJK input, and restart continuity @desktop", async () => {
    const hc = process.env.SIGO_TEST_HC;
    test.skip(
      !isProtoLane || !rustCli || !existsSync(rustCli) || !hc,
      "Requires Desktop proto build (VITE_SIGO_DAEMON_PROTOCOL=proto), SIGO_TEST_CLI, and SIGO_TEST_HC.",
    );
    test.setTimeout(90_000);

    root = mkdtempSync("/tmp/sigo-dproto-term-");
    chmodSync(root, 0o700);
    const stateDir = join(root, "state");
    mkdirSync(stateDir, { mode: 0o700 });
    const core = await startCore(join(root, "core"), "desktop-proto-probe");

    const daemonEnv = {
      PATH: process.env.PATH ?? "",
      HOME: root,
      SIGO_STATE_DIR: stateDir,
      HC_SOCKET: core.socketPath,
      SIGO_CORE_SOCKETS: "[]",
      SIGO_PORT: "0",
    };

    try {
      daemon = runHostDaemon(daemonEnv, 20_000, false, rustCli);
      await daemon.origin;
      const firstPid = daemon.pid;
      expect(firstPid).toBeGreaterThan(0);

      app = await launchDesktop(root, undefined, {
        manageDaemon: false,
        env: { SIGO_STATE_DIR: stateDir, HC_SOCKET: core.socketPath },
      });
      const window = await app.firstWindow();
      await window.waitForFunction(() =>
        Boolean(
          (globalThis as { desktopWorkbench?: RendererDesktopBridge }).desktopWorkbench?.daemon,
        ),
      );

      // Resolve environmentId & coreId via Desktop's Unix-socket-backed `/api/terminals`.
      const directory = (await window.evaluate(async () => {
        const res = await fetch("/api/terminals", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        if (!res.ok) throw new Error(`terminals failed: ${res.status}`);
        return res.json();
      })) as {
        environmentId: string;
        cores: { coreId: string; terminals: { address: string }[] }[];
      };
      const targetCore = directory.cores.find((c) => c.terminals.some((t) => t.address === "t7"));
      expect(targetCore).toBeDefined();
      const reference = {
        environmentId: directory.environmentId,
        coreId: targetCore!.coreId,
        address: "t7",
      };

      const mountBytes = Array.from(
        encodeTerminalRecords([
          { kind: "mount", mountId: 1, visible: true, reference, resume: {} },
        ]),
      );
      const takeAndInputBytes = Array.from(
        encodeTerminalRecords([
          { kind: "take", mountId: 1, takeId: 1, cols: 84, rows: 26 },
          {
            kind: "input",
            mountId: 1,
            epoch: 2,
            seq: 1,
            data: new Uint8Array(Buffer.from("A中文", "utf8")),
          },
        ]),
      );

      // Drive the real Electron preload `terminalRecords.connect()` -> `bridgeRendererRecordsPort` -> Rust Unix mux.
      const firstChunks = await window.evaluate(
        async ({ mountFrame, takeFrame }) => {
          const bridge = (
            globalThis as {
              desktopWorkbench?: { terminalRecords?: { connect(): void } };
            }
          ).desktopWorkbench;
          if (!bridge?.terminalRecords) throw new Error("Missing desktopWorkbench.terminalRecords");
          const port = await new Promise<MessagePort>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("Timed out waiting for port")), 10_000);
            const onMessage = (event: MessageEvent<unknown>) => {
              const data = event.data as { sigo?: string; link?: { kind?: string } } | null;
              if (data?.sigo !== "terminal-records-link") return;
              globalThis.removeEventListener("message", onMessage);
              clearTimeout(timer);
              const received = event.ports[0];
              if (data.link?.kind === "port" && received) resolve(received);
              else reject(new Error(`Unexpected link: ${JSON.stringify(data.link)}`));
            };
            globalThis.addEventListener("message", onMessage);
            bridge.terminalRecords!.connect();
          });

          const collected: number[][] = [];
          let sentTake = false;
          let totalText = "";
          const decoder = new TextDecoder();

          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              port.close();
              reject(new Error(`Timed out waiting for PTY echo; saw: ${totalText}`));
            }, 15_000);
            port.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
              if (!(data instanceof Uint8Array)) return;
              collected.push(Array.from(data));
              port.postMessage({ ack: data.byteLength });
              totalText += decoder.decode(data, { stream: true });
              if (!sentTake && totalText.includes("KEYS[]")) {
                sentTake = true;
                port.postMessage(new Uint8Array(takeFrame));
              }
              if (sentTake && totalText.includes("KEYS[41e4b8ade69687]")) {
                clearTimeout(timer);
                port.close();
                resolve();
              }
            });
            port.start();
            port.postMessage(new Uint8Array(mountFrame));
          });
          return collected;
        },
        { mountFrame: mountBytes, takeFrame: takeAndInputBytes },
      );

      const reader = new TerminalRecordReader(decodeDownstreamRecord);
      const records: DownstreamRecord[] = [];
      for (const chunk of firstChunks) {
        records.push(...reader.push(new Uint8Array(chunk)));
      }
      expect(records[0]).toMatchObject({ kind: "hello", version: TERMINAL_RECORDS_VERSION });
      expect(records).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "control",
            mountId: 1,
            takeId: 1,
            take: "taken",
            owner: "self",
          }),
          expect.objectContaining({
            kind: "input_receipt",
            mountId: 1,
            seq: 1,
            result: "accepted",
          }),
          expect.objectContaining({
            kind: "size",
            mountId: 1,
            cols: 84,
            rows: 26,
          }),
        ]),
      );

      const beforeRestart = await core.probe();
      expect(beforeRestart.keys).toBe(Buffer.from("A中文", "utf8").toString("hex"));

      // Restart Rust daemon (new PID) and verify Desktop reconnects & preserves the live PTY.
      await daemon.stop();
      daemon = runHostDaemon(daemonEnv, 20_000, false, rustCli);
      await daemon.origin;
      expect(daemon.pid).not.toBe(firstPid);

      await expect
        .poll(
          async () => {
            const hello = await window.evaluate(async () => {
              const bridge = (globalThis as { desktopWorkbench?: RendererDesktopBridge })
                .desktopWorkbench;
              return bridge?.daemon?.hello();
            });
            return hello?.daemon?.pid;
          },
          { timeout: 15_000 },
        )
        .toBe(daemon.pid);

      const resumeMountBytes = Array.from(
        encodeTerminalRecords([
          { kind: "mount", mountId: 2, visible: true, reference, resume: {} },
        ]),
      );
      const resumedText = await window.evaluate(async (mountFrame) => {
        const bridge = (
          globalThis as {
            desktopWorkbench?: { terminalRecords?: { connect(): void } };
          }
        ).desktopWorkbench;
        const port = await new Promise<MessagePort>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error("Timed out waiting for resume port")),
            10_000,
          );
          const onMessage = (event: MessageEvent<unknown>) => {
            const data = event.data as { sigo?: string; link?: { kind?: string } } | null;
            if (data?.sigo !== "terminal-records-link") return;
            globalThis.removeEventListener("message", onMessage);
            clearTimeout(timer);
            const received = event.ports[0];
            if (data.link?.kind === "port" && received) resolve(received);
            else reject(new Error(`Unexpected link: ${JSON.stringify(data.link)}`));
          };
          globalThis.addEventListener("message", onMessage);
          bridge!.terminalRecords!.connect();
        });
        let seen = "";
        const decoder = new TextDecoder();
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            port.close();
            reject(new Error(`Timed out waiting for resumed frame; saw: ${seen}`));
          }, 15_000);
          port.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
            if (!(data instanceof Uint8Array)) return;
            port.postMessage({ ack: data.byteLength });
            seen += decoder.decode(data, { stream: true });
            if (seen.includes("KEYS[41e4b8ade69687]")) {
              clearTimeout(timer);
              port.close();
              resolve();
            }
          });
          port.start();
          port.postMessage(new Uint8Array(mountFrame));
        });
        return seen;
      }, resumeMountBytes);

      expect(resumedText).toContain("KEYS[41e4b8ade69687]");
      const afterRestart = await core.probe();
      expect(afterRestart.pid).toBe(beforeRestart.pid);
    } finally {
      await core.stop();
    }
  });
});

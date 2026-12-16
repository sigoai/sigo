import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import {
  CoreManagementService,
  CorePowerEventKind,
  CorePowerState,
  CoreSelectOutcome,
  createDaemonRpcServer,
  DaemonRpcError,
  EnvironmentService,
  ModelAccessService,
  OWNER_ONLY_DOMAIN_CODE,
  StatusCode,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import {
  accountLinkStatusSchema,
  coreLogSchema,
  corePowerReplySchema,
  coreSelectReplySchema,
  coreStateSchema,
  hostDaemonStatusSchema,
  localEnvironmentSchema,
} from "@sigo/environment/contract";
import { openLocalSession } from "@sigo/secure-channel";
import { afterEach, describe, expect, it } from "vitest";

import { HostDaemonClient } from "../src/host-daemon-client.ts";
import { DesktopUnixDaemonConnection } from "../src/unix-daemon-connection.ts";
import { UnixHostDaemon } from "../src/unix-host-daemon.ts";
import { createUnixSocketCarrier } from "../src/unix-socket-carrier.ts";
import { DAEMON_SOCKET_FILE } from "../src/unix-socket-path.ts";
import { serveWorkbenchApi } from "../src/workbench-protocol.ts";

describe("Desktop proto CoreManagementService routes and UnixHostDaemon adoption", () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join("/tmp", `${prefix}-`));
    chmodSync(dir, 0o700);
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  async function startMockCoreDaemon(
    stateDirectory: string,
    options: { pid?: number; host?: string; denyOwnerOnly?: boolean } = {},
  ) {
    const pid = options.pid ?? 7777;
    const host = options.host ?? "cli";
    const socketPath = join(stateDirectory, DAEMON_SOCKET_FILE);
    const sessions: { close(): void }[] = [];
    const selected: string[] = [];
    const powerEvents: { event: CorePowerEventKind; atMs: number }[] = [];

    const register = (rpc: DaemonRpcServer) => {
      rpc.handleUnary(EnvironmentService.method.hello, () => ({
        protocolVersion: 1,
        appVersion: "1.0.0",
        features: [],
        daemon: {
          environmentId: "env-core-test",
          appVersion: "1.0.0",
          protocolVersions: [1],
          features: [],
          pid,
          startedAtMs: 1_700_000_000_000 + pid,
          host,
        },
        degraded: [],
      }));
      rpc.handleUnary(EnvironmentService.method.status, () => ({
        daemon: {
          environmentId: "env-core-test",
          appVersion: "1.0.0",
          protocolVersions: [1],
          features: [],
          pid,
          startedAtMs: 1_700_000_000_000 + pid,
          host,
        },
        linkState: "not_linked",
        serviceOrigin: "",
        trustedDevices: 0,
        workbenchOrigin: "http://127.0.0.1:4321",
        degraded: [],
      }));

      const guardOwner = () => {
        if (options.denyOwnerOnly) {
          throw new DaemonRpcError(
            StatusCode.PERMISSION_DENIED,
            OWNER_ONLY_DOMAIN_CODE,
            "Only the local owner may call this procedure.",
          );
        }
      };

      rpc.handleUnary(CoreManagementService.method.getLocalEnvironment, () => {
        guardOwner();
        return { id: "env-core-test", name: "workstation" };
      });
      rpc.handleUnary(CoreManagementService.method.getAccountLinkStatus, () => {
        guardOwner();
        return {
          linked: {
            service: "https://api.sigo.sh",
            accountId: "acct-1",
            accountName: "Ada Lovelace",
          },
          login: undefined,
        };
      });
      rpc.handleUnary(CoreManagementService.method.linkAccount, (req) => {
        guardOwner();
        return {
          ...(req.bearer
            ? {
                linked: { service: req.service, accountId: "acct-1", accountName: "Ada Lovelace" },
              }
            : {}),
          login: {
            state: req.bearer ? "linked" : "pending",
            service: req.service,
            ...(!req.bearer
              ? {
                  userCode: "ABCD-1234",
                  verificationUri: `${req.service}/device`,
                  expiresAtMs: 1_700_000_500_000,
                }
              : {}),
          },
        };
      });
      rpc.handleUnary(CoreManagementService.method.getCoreState, () => {
        guardOwner();
        return {
          current: {
            source: { kind: "scanned", sockets: ["/tmp/core-a.sock"] },
            state: "reachable",
            coreIds: ["core-a"],
          },
          candidates: [
            { socket: "/tmp/core-a.sock", state: "reachable", coreId: "core-a", terminals: 2 },
            { socket: "/tmp/core-b.sock", state: "unreachable" },
          ],
        };
      });
      rpc.handleUnary(CoreManagementService.method.selectCore, (req) => {
        guardOwner();
        selected.push(req.socket);
        return {
          outcome:
            req.socket === "/tmp/core-a.sock"
              ? CoreSelectOutcome.SELECTED
              : CoreSelectOutcome.NOT_FOUND,
        };
      });
      rpc.handleUnary(CoreManagementService.method.getCoreLog, () => {
        guardOwner();
        return {
          entries: [
            {
              atMs: 1_700_000_000_100,
              kind: "connected",
              detail: "/tmp/core-a.sock",
              scope: "local_core",
              stage: "rpc",
              code: "ok",
              outcome: "ok",
            },
          ],
        };
      });
      rpc.handleUnary(CoreManagementService.method.reportCorePower, (req) => {
        guardOwner();
        powerEvents.push({ event: req.event, atMs: req.atMs });
        return {
          ok: true,
          state:
            req.event === CorePowerEventKind.SUSPEND
              ? CorePowerState.SUSPENDED
              : CorePowerState.PROBING,
        };
      });
      rpc.handleUnary(CoreManagementService.method.getHostDaemonStatus, () => {
        guardOwner();
        return {
          host,
          pid,
          startedAtMs: 1_700_000_000_000 + pid,
          appVersion: "1.0.0",
        };
      });
      rpc.handleUnary(ModelAccessService.method.detectCliAgents, () => {
        guardOwner();
        return {
          detectedClis: [
            {
              id: "codex",
              binary: "codex",
              displayName: "Codex CLI",
              detected: true,
              status: "ready",
              executablePath: "/usr/local/bin/codex",
              version: "1.0.0",
              brainAdapterKind: "codex-app-server",
              codingRunCommand: "codex exec",
              updatedAt: 1_700_000_000_000,
            },
          ],
          recommendedCodingCli: "codex",
        };
      });
    };

    const server = createServer((socket) => {
      const carrier = createUnixSocketCarrier(socket, new AbortController().signal);
      void openLocalSession(carrier, "responder").then((session) => {
        sessions.push(session);
        register(createDaemonRpcServer(session));
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    chmodSync(socketPath, 0o600);
    return {
      selected,
      powerEvents,
      async stop() {
        for (const session of sessions) session.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        rmSync(socketPath, { force: true });
      },
    };
  }

  it("dispatches all CoreManagementService local-owner routes over Unix socket and enforces body limits", async () => {
    const stateDir = makeTempDir("sigo-proto-core");
    const mock = await startMockCoreDaemon(stateDir);
    cleanups.push(() => mock.stop());

    const client = new HostDaemonClient({
      stateDirectory: stateDir,
      appVersion: "1.0.0",
    });
    cleanups.push(() => client.close());
    const window = { lifetime: new AbortController(), hostDaemon: client.session() };
    const post = (path: string, body: unknown = {}) =>
      serveWorkbenchApi(
        new Request(`sigo-local://workbench${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        window,
      );

    const envRes = await post("/api/environment");
    expect(envRes.status).toBe(200);
    expect(localEnvironmentSchema.parse(await envRes.json())).toEqual({
      id: "env-core-test",
      name: "workstation",
    });

    const linkStatusRes = await post("/api/account/link/status");
    expect(linkStatusRes.status).toBe(200);
    expect(accountLinkStatusSchema.parse(await linkStatusRes.json()).linked?.accountName).toBe(
      "Ada Lovelace",
    );

    const linkRes = await post("/api/account/link", {
      service: "https://api.sigo.sh",
      bearer: "tok-123",
    });
    expect(linkRes.status).toBe(200);
    expect(accountLinkStatusSchema.parse(await linkRes.json()).login?.state).toBe("linked");

    const coreRes = await post("/api/core");
    expect(coreRes.status).toBe(200);
    expect(coreStateSchema.parse(await coreRes.json())).toMatchObject({
      current: { state: "reachable", coreIds: ["core-a"] },
    });

    const selectRes = await post("/api/core/select", { socket: "/tmp/core-a.sock" });
    expect(selectRes.status).toBe(200);
    expect(coreSelectReplySchema.parse(await selectRes.json())).toEqual({ outcome: "selected" });
    expect(mock.selected).toEqual(["/tmp/core-a.sock"]);

    const invalidSelect = await post("/api/core/select", { socket: 42 });
    expect(invalidSelect.status).toBe(400);
    expect(await invalidSelect.json()).toEqual({ error: "invalid_request" });

    const logRes = await post("/api/core/log");
    expect(logRes.status).toBe(200);
    expect(coreLogSchema.parse(await logRes.json()).entries[0]?.kind).toBe("connected");

    const suspendRes = await post("/api/core/power", { event: "suspend", at: 1000 });
    expect(suspendRes.status).toBe(200);
    expect(corePowerReplySchema.parse(await suspendRes.json())).toEqual({
      ok: true,
      state: "suspended",
    });
    expect(mock.powerEvents).toEqual([{ event: CorePowerEventKind.SUSPEND, atMs: 1000 }]);

    const companionRes = await post("/api/companion");
    expect(companionRes.status).toBe(200);
    expect(hostDaemonStatusSchema.parse(await companionRes.json()).pid).toBe(7777);

    const detectCliRes = await post("/api/models/cli/detect");
    expect(detectCliRes.status).toBe(200);
    expect(await detectCliRes.json()).toMatchObject({
      recommendedCodingCli: "codex",
      detectedClis: [{ id: "codex", detected: true, status: "ready" }],
    });

    const oversized = await serveWorkbenchApi(
      new Request("sigo-local://workbench/api/companion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "x".repeat(5_000),
      }),
      window,
    );
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toEqual({ error: "payload_too_large" });
  });

  it("maps owner_only RPC refusals to HTTP 403", async () => {
    const stateDir = makeTempDir("sigo-proto-acl");
    const mock = await startMockCoreDaemon(stateDir, { denyOwnerOnly: true });
    cleanups.push(() => mock.stop());

    const client = new HostDaemonClient({
      stateDirectory: stateDir,
      appVersion: "1.0.0",
    });
    cleanups.push(() => client.close());
    const window = { lifetime: new AbortController(), hostDaemon: client.session() };

    const coreRes = await serveWorkbenchApi(
      new Request("sigo-local://workbench/api/core", { method: "POST", body: "{}" }),
      window,
    );
    expect(coreRes.status).toBe(403);
    expect(await coreRes.json()).toEqual({ error: "owner_only" });
  });

  it("adopts an externally started CLI daemon as external without spawning a duplicate", async () => {
    const stateDir = makeTempDir("sigo-proto-ext");
    const mock = await startMockCoreDaemon(stateDir, { pid: 8888, host: "cli" });
    cleanups.push(() => mock.stop());

    const connection = new DesktopUnixDaemonConnection({
      stateDirectory: stateDir,
      appVersion: "1.0.0",
    });
    const host = new UnixHostDaemon({
      connection,
      onChange: () => {},
      spawnDaemon: {
        executable: "/nonexistent/must-not-be-spawned",
        stateDirectory: stateDir,
      },
    });
    cleanups.push(() => host.stop());

    host.launch();
    await host.whenServing(AbortSignal.timeout(5_000));
    await expect
      .poll(() => host.state, { timeout: 5_000 })
      .toEqual({
        state: "external",
        holder: { host: "cli", pid: 8888, startedAt: 1_700_000_008_888 },
      });
    expect(host.ownsChild).toBe(false);
  });
});

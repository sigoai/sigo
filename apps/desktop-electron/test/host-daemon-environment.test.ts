import {
  CoreManagementService,
  CorePowerEventKind,
  CorePowerState,
  createDaemonRpcServer,
  DaemonRpcError,
  DOMAIN_CODES,
  EnvironmentService,
  NotificationsService,
  StatusCode,
  TerminalDirectoryService,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { afterEach, expect, test } from "vitest";

import { HostDaemonEnvironment } from "../src/host-daemon-environment.ts";
import { DesktopUnixDaemonConnection } from "../src/unix-daemon-connection.ts";

// The Desktop main process calls the Host daemon with typed Protobuf RPCs over its shared Unix
// socket session (ADR-0083). These tests answer those RPCs from an in-memory Host daemon.

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup();
});

function environmentAgainst(setup: (daemon: DaemonRpcServer) => void): HostDaemonEnvironment {
  const connection = new DesktopUnixDaemonConnection({
    stateDirectory: "/nonexistent",
    appVersion: "1.0.0",
    openCarrier: () => {
      const [client, server] = createMemoryCarrierPair();
      void openLocalSession(server, "responder").then((session) => {
        const daemon = createDaemonRpcServer(session);
        daemon.handleUnary(EnvironmentService.method.hello, () => ({
          protocolVersion: 1,
          appVersion: "1.0.0",
          features: [],
          degraded: [],
        }));
        setup(daemon);
        cleanups.push(() => session.close());
      });
      return client;
    },
  });
  cleanups.push(() => connection.close());
  return new HostDaemonEnvironment(connection);
}

const signal = () => AbortSignal.timeout(4_000);

test("reads the local Environment once and retries after a refusal", async () => {
  let calls = 0;
  const environment = environmentAgainst((daemon) => {
    daemon.handleUnary(CoreManagementService.method.getLocalEnvironment, () => {
      calls += 1;
      if (calls === 1)
        throw new DaemonRpcError(StatusCode.PERMISSION_DENIED, DOMAIN_CODES.OWNER_ONLY, "refused");
      return { id: "env-1", name: "workstation" };
    });
  });

  await expect(environment.local()).rejects.toMatchObject({ domainCode: DOMAIN_CODES.OWNER_ONLY });
  expect(await environment.local()).toEqual({ id: "env-1", name: "workstation" });
  expect(await environment.local()).toEqual({ id: "env-1", name: "workstation" });
  expect(calls).toBe(2);
});

test("reads the Account link and links with the desktop Account session", async () => {
  const requests: { service: string; bearer?: string | undefined }[] = [];
  const environment = environmentAgainst((daemon) => {
    daemon.handleUnary(CoreManagementService.method.getAccountLinkStatus, () => ({}));
    daemon.handleUnary(CoreManagementService.method.linkAccount, ({ service, bearer }) => {
      requests.push({ service, bearer });
      return {
        linked: { service, accountId: "acct-1", accountName: "Ada Lovelace" },
        login: { state: "linked", service },
      };
    });
  });

  expect(await environment.linkStatus(signal())).toEqual({ linked: null, login: null });
  const linked = await environment.link(new URL("https://api.sigo.sh/ignored"), "session-token");
  expect(linked.linked).toEqual({
    service: "https://api.sigo.sh",
    accountId: "acct-1",
    accountName: "Ada Lovelace",
  });
  expect(linked.login).toMatchObject({ state: "linked", service: "https://api.sigo.sh" });
  expect(requests).toEqual([{ service: "https://api.sigo.sh", bearer: "session-token" }]);
});

test("stages screenshot bytes unchanged and reports a missing terminal", async () => {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
  const staged: { name: string; terminalId: string | undefined; data: number[] }[] = [];
  const environment = environmentAgainst((daemon) => {
    daemon.handleUnary(TerminalDirectoryService.method.stageScreenshot, (request) => {
      if (request.target?.terminalId !== "t7")
        throw new DaemonRpcError(StatusCode.NOT_FOUND, "terminal_unavailable", "missing");
      staged.push({
        name: request.name,
        terminalId: request.target.terminalId,
        data: [...request.data],
      });
      return { path: "/core/files/t7/Screenshot.png" };
    });
  });
  const target = { environmentId: "env-1", coreId: "core-1", terminalId: "t7" };

  expect(await environment.stageScreenshot(target, "Screenshot.png", bytes, signal())).toBe(
    "/core/files/t7/Screenshot.png",
  );
  expect(staged).toEqual([
    { name: "Screenshot.png", terminalId: "t7", data: [0x89, 0x50, 0x4e, 0x47, 0x00, 0xff] },
  ]);
  await expect(
    environment.stageScreenshot({ ...target, terminalId: "t8" }, "Screenshot.png", bytes, signal()),
  ).rejects.toMatchObject({ domainCode: "terminal_unavailable" });
});

test("reports handoff presence, cleared focus, and system power events", async () => {
  const reports: unknown[] = [];
  const environment = environmentAgainst((daemon) => {
    daemon.handleUnary(NotificationsService.method.reportHandoffPresence, ({ away, at }) => {
      reports.push({ away, at });
      return { reported: true };
    });
    daemon.handleUnary(NotificationsService.method.reportHandoffFocus, ({ terminal, since }) => {
      reports.push({ focused: terminal !== undefined, since });
      return { reported: true };
    });
    daemon.handleUnary(CoreManagementService.method.reportCorePower, ({ event, atMs }) => {
      reports.push({ event, atMs });
      return { ok: true, state: CorePowerState.SUSPENDED };
    });
  });

  await environment.reportPresence({ away: true, at: 1_700_000_000_001 }, signal());
  await environment.reportFocus({ terminal: null, since: 1_700_000_000_002 }, signal());
  await environment.reportCorePower("suspend", 1_700_000_000_003, signal());
  await environment.reportCorePower("resume", 1_700_000_000_004, signal());

  expect(reports).toEqual([
    { away: true, at: 1_700_000_000_001 },
    { focused: false, since: 1_700_000_000_002 },
    { event: CorePowerEventKind.SUSPEND, atMs: 1_700_000_000_003 },
    { event: CorePowerEventKind.RESUME, atMs: 1_700_000_000_004 },
  ]);
});

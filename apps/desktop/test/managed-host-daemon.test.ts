import {
  DaemonRpcError,
  DOMAIN_CODES,
  EnvironmentService,
  StatusCode,
} from "@sigo/daemon-protocol";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { ComputerServiceIntent } from "../src/computer-service.ts";
import { ManagedHostDaemon } from "../src/managed-host-daemon.ts";
import { DesktopUnixDaemonConnection } from "../src/unix-daemon-connection.ts";
import { UnixSocketSecurityError } from "../src/unix-socket-path.ts";
import { MemoryDaemon } from "./memory-daemon.ts";

let daemon: MemoryDaemon;
let hosts: ManagedHostDaemon[];
const onChange = vi.fn();
const persist = vi.fn();
const install = vi.fn<(signal: AbortSignal) => Promise<void>>();
const command = vi.fn<() => Promise<void>>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  daemon = new MemoryDaemon();
  hosts = [];
  onChange.mockReset();
  persist.mockReset();
  install.mockReset().mockImplementation(async () => daemon.serve({ pid: 502 }));
  command.mockReset().mockImplementation(async () => daemon.stop());
});

afterEach(() => {
  for (const host of hosts) host.detach();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function openHost(intent: ComputerServiceIntent = "online", runtimeVersion?: string) {
  const connection = new DesktopUnixDaemonConnection({
    stateDirectory: "/nonexistent/sigo-managed-test",
    openCarrier: daemon.openCarrier,
  });
  const host = new ManagedHostDaemon({
    connection,
    ...(runtimeVersion !== undefined && { runtimeVersion }),
    install,
    onChange,
    controls: { intent, persist, command },
  });
  hosts.push(host);
  return { host, connection };
}

test("going offline preserves the registration and prevents Desktop from installing it again", async () => {
  daemon.serve({ pid: 502 });
  const { host, connection } = openHost();
  host.launch();
  await vi.advanceTimersByTimeAsync(0);
  expect(host.serving).toBe(true);
  const stopping = host.change("stop");
  await vi.advanceTimersByTimeAsync(50);
  expect(await stopping).toBe(true);
  expect(command).toHaveBeenCalledWith("stop", expect.any(AbortSignal));
  expect(persist).toHaveBeenLastCalledWith("offline");
  expect(host.computerService).toEqual({ status: "offline", serving: false, busy: false });
  expect(connection.state).toEqual({ status: "paused" });
  host.detach();

  const attempts = daemon.attempts;
  const { host: reopened } = openHost("offline");
  reopened.launch();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(install).not.toHaveBeenCalled();
  expect(daemon.attempts).toBe(attempts);
  expect(reopened.computerService?.status).toBe("offline");
  const starting = reopened.change("start");
  await vi.advanceTimersByTimeAsync(50);
  expect(await starting).toBe(true);
  expect(install).toHaveBeenCalledOnce();
  expect(reopened.computerService?.status).toBe("running");
});

test("stopping fails and stays connected while an independent Host daemon still answers", async () => {
  daemon.serve({ pid: 502 });
  command.mockResolvedValue(undefined);
  const { host } = openHost();
  host.launch();
  await vi.advanceTimersByTimeAsync(0);
  const stopping = host.change("stop");
  await vi.advanceTimersByTimeAsync(0);
  expect(await stopping).toBe(false);
  expect(host.computerService).toMatchObject({ status: "attention", serving: true });
  expect(daemon.accepted).toBe(1);
  daemon.stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(host.serving).toBe(false);
  expect(install).not.toHaveBeenCalled();
});

test.each([
  ["missing", () => new UnixSocketSecurityError("missing", "/daemon.sock", "Missing.")],
  ["refused", () => Object.assign(new Error("connect"), { code: "ECONNREFUSED" })],
])("a %s socket installs the Host daemon on the first failed attempt", async (_name, failure) => {
  daemon.failure = failure;
  const { host } = openHost();
  host.launch();
  await vi.advanceTimersByTimeAsync(0);
  expect(install).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(50);
  expect(host.serving).toBe(true);
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(install).toHaveBeenCalledOnce();
  expect(daemon.accepted).toBe(1);
});

test("a socket with unsafe permissions needs attention and is never replaced by an install", async () => {
  daemon.failure = () => new UnixSocketSecurityError("wrong_owner", "/daemon.sock", "Owner.");
  const { host } = openHost();
  host.launch();
  await vi.advanceTimersByTimeAsync(9_000);
  expect(host.computerService?.status).toBe("starting");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(host.computerService?.status).toBe("attention");
  expect(install).not.toHaveBeenCalled();
});

test("a planned restart keeps the service running without an install or a change notice", async () => {
  daemon.serve({ pid: 502 });
  const { host } = openHost();
  host.launch();
  await vi.advanceTimersByTimeAsync(0);
  onChange.mockClear();
  daemon.stop();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(host.computerService?.status).toBe("running");
  daemon.serve({ pid: 503 });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(host.computerService?.status).toBe("running");
  expect(install).not.toHaveBeenCalled();
  // The replacement process is a new holder, which the tray and Settings describe.
  expect(onChange).toHaveBeenCalledOnce();
});

test("a service lost past the grace period is installed again", async () => {
  daemon.serve({ pid: 502 });
  const { host } = openHost();
  host.launch();
  await vi.advanceTimersByTimeAsync(0);
  daemon.stop();
  await vi.advanceTimersByTimeAsync(9_999);
  expect(install).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_100);
  expect(install).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(host.serving).toBe(true);
});

test("a failed install needs attention and is tried again after 15 seconds", async () => {
  install.mockRejectedValueOnce(new Error("installer failed"));
  const { host } = openHost();
  host.launch();
  await vi.advanceTimersByTimeAsync(0);
  expect(host.computerService?.status).toBe("attention");
  await vi.advanceTimersByTimeAsync(14_999);
  expect(install).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1_001);
  expect(install).toHaveBeenCalledTimes(2);
  expect(host.computerService?.status).toBe("running");
});

test("Desktop waits for a live legacy holder, installs once, and detaches without stopping service", async () => {
  daemon.serve({ pid: 501, host: "desktop" });
  const { host } = openHost();
  host.launch();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(host.serving).toBe(false);
  expect(host.computerService?.status).toBe("starting");
  expect(install).not.toHaveBeenCalled();
  const serving = host.whenServing(new AbortController().signal);
  daemon.stop();
  await vi.advanceTimersByTimeAsync(100);
  await serving;
  expect(install).toHaveBeenCalledOnce();
  host.detach();
  const { attempts } = daemon;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(daemon.attempts).toBe(attempts);
  expect(install).toHaveBeenCalledOnce();
});

test.each([
  ["the Host daemon", DOMAIN_CODES.UPDATE_DAEMON, 1],
  ["Desktop", DOMAIN_CODES.UPDATE_CLIENT, 0],
])(
  "an incompatible %s update installs the bundled service %3$i time(s)",
  async (_, code, times) => {
    daemon.listen((rpc) =>
      rpc.handleUnary(EnvironmentService.method.hello, () => {
        throw new DaemonRpcError(StatusCode.FAILED_PRECONDITION, code, "mismatch");
      }),
    );
    install.mockImplementation(async () => {
      daemon.serve({ pid: 502 });
      daemon.drop();
    });
    const { host } = openHost();
    host.launch();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(install).toHaveBeenCalledTimes(times);
    expect(host.serving).toBe(times === 1);
  },
);

test("an incompatible service can be stopped", async () => {
  daemon.listen((rpc) =>
    rpc.handleUnary(EnvironmentService.method.hello, () => {
      throw new DaemonRpcError(
        StatusCode.FAILED_PRECONDITION,
        DOMAIN_CODES.UPDATE_CLIENT,
        "mismatch",
      );
    }),
  );
  const { host } = openHost();
  host.launch();
  await vi.advanceTimersByTimeAsync(0);
  const stopping = host.change("stop");
  await vi.advanceTimersByTimeAsync(50);
  expect(await stopping).toBe(true);
  expect(host.computerService?.status).toBe("offline");
});

test("a serving daemon on an older release is upgraded to the bundled runtime once", async () => {
  daemon.serve({ pid: 502, version: "0.1.20" });
  install.mockImplementation(async () => daemon.serve({ pid: 503, version: "0.1.24" }));
  const { host, connection } = openHost("online", "0.1.24");
  host.launch();
  await vi.advanceTimersByTimeAsync(50);
  expect(install).toHaveBeenCalledOnce();
  expect(host.computerService?.status).toBe("running");
  await vi.advanceTimersByTimeAsync(50);
  expect(host.state).toEqual({ state: "running" });
  expect(connection.state.status).toBe("connected");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(install).toHaveBeenCalledOnce();
});

test("a failed upgrade keeps the older daemon serving and is not retried until relaunch", async () => {
  daemon.serve({ pid: 502, version: "0.1.20" });
  install.mockRejectedValue(new Error("candidate unhealthy"));
  const { host } = openHost("online", "0.1.24");
  host.launch();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(install).toHaveBeenCalledOnce();
  expect(host.serving).toBe(true);
});

test("a serving daemon on the bundled or a newer release is left alone", async () => {
  for (const version of ["0.1.24", "0.2.0"]) {
    daemon.serve({ pid: 502, version });
    const { host } = openHost("online", "0.1.24");
    host.launch();
    await vi.advanceTimersByTimeAsync(50);
    expect(host.serving).toBe(true);
    host.detach();
  }
  expect(install).not.toHaveBeenCalled();
});

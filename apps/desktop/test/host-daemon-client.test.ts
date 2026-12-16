import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createDaemonRpcServer, EnvironmentService } from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { afterEach, expect, test } from "vitest";

import { findServingHostDaemon } from "../src/host-daemon-client.ts";

/** Single-instance lock holder reported by the mock Host daemon (CLI sigo). */
const HOLDER = { host: "cli", pid: 4242, startedAt: 1_700_000_000_000 };

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup();
});

function stateDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "sigo-host-daemon-client-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("discovers the existing holder through the Unix socket mux and returns none when unreachable", async () => {
  const directory = stateDirectory();
  expect(await findServingHostDaemon(directory, AbortSignal.timeout(300))).toBeUndefined();

  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const ready = openLocalSession(serverCarrier, "responder").then((session) => {
    const rpc = createDaemonRpcServer(session);
    rpc.handleUnary(EnvironmentService.method.hello, () => ({
      protocolVersion: 1,
      appVersion: "1.0.0",
      features: [],
      daemon: {
        environmentId: "env-holder",
        appVersion: "1.0.0",
        protocolVersions: [1],
        features: [],
        pid: HOLDER.pid,
        startedAtMs: HOLDER.startedAt,
        host: HOLDER.host,
      },
      degraded: [],
    }));
    rpc.handleUnary(EnvironmentService.method.status, () => ({
      daemon: {
        environmentId: "env-holder",
        appVersion: "1.0.0",
        protocolVersions: [1],
        features: [],
        pid: HOLDER.pid,
        startedAtMs: HOLDER.startedAt,
        host: HOLDER.host,
      },
      linkState: "not_linked",
      trustedDevices: 0,
      degraded: [],
    }));
    return session;
  });
  try {
    expect(
      await findServingHostDaemon(
        directory,
        AbortSignal.timeout(5_000),
        "1.0.0",
        () => clientCarrier,
      ),
    ).toEqual(HOLDER);
  } finally {
    const session = await ready;
    session.close();
  }
});

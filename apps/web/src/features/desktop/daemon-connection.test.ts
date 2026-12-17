import { createTestQueryClient } from "@sigo/state/testing";
import { QueryObserver } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { onDaemonConnected, resumeLocalEnvironment } from "./daemon-connection.ts";
import type { DesktopWorkbench } from "./desktop-workbench.ts";

const hello = { protocolVersion: 1, appVersion: "1.0.0", features: [], degraded: [] };

function bridge() {
  let push: ((state: unknown) => void) | undefined;
  const desktop = {
    onDaemonStateChange: (listener: (state: unknown) => void) => {
      push = listener;
      return () => {
        push = undefined;
      };
    },
  } as unknown as DesktopWorkbench;
  return { desktop, push: (state: unknown) => push?.(state) };
}

test("reports each new Host daemon connection and ignores other or malformed states", () => {
  const { desktop, push } = bridge();
  const generations: number[] = [];
  const stop = onDaemonConnected(desktop, (generation) => generations.push(generation));
  push({ status: "reconnecting", graceDeadline: 1, lastHello: hello });
  push({ status: "connected", hello, generation: 2 });
  push({ status: "connected", generation: 3 });
  push({ status: "unavailable", reason: "not_running" });
  push({ status: "connected", hello, generation: 4 });
  stop();
  push({ status: "connected", hello, generation: 5 });
  expect(generations).toEqual([2, 4]);
});

test("older Desktop builds without connection states are left alone", () => {
  const desktop = {} as unknown as DesktopWorkbench;
  expect(() => onDaemonConnected(desktop, () => undefined)()).not.toThrow();
});

test("a new connection probes the channel and reruns only failed reads of the local Environment", async () => {
  const queries = createTestQueryClient();
  const reads = {
    failed: vi.fn().mockRejectedValueOnce(new Error("Stream reset.")).mockResolvedValue("ready"),
    loaded: vi.fn().mockResolvedValue("ready"),
    other: vi.fn().mockRejectedValue(new Error("Offline.")),
  };
  const keys = {
    failed: ["environment", "local:env-local", "devices"],
    loaded: ["local-environment", "env-local", "core"],
    other: ["environment", "env-remote", "devices"],
  };
  const stops = (["failed", "loaded", "other"] as const).map((name) =>
    new QueryObserver(queries, { queryKey: keys[name], queryFn: () => reads[name]() }).subscribe(
      () => undefined,
    ),
  );
  await vi.waitFor(() => expect(queries.isFetching()).toBe(0));
  const probe = vi.fn();
  const client = {
    target: { via: "local", environmentId: "env-local" },
    channel: async () => ({ probe }),
  } as unknown as EnvironmentClient;
  await resumeLocalEnvironment(client, queries);
  expect(probe).toHaveBeenCalledOnce();
  expect(reads.failed).toHaveBeenCalledTimes(2);
  expect(queries.getQueryData(keys.failed)).toBe("ready");
  expect(reads.loaded).toHaveBeenCalledOnce();
  expect(reads.other).toHaveBeenCalledOnce();
  for (const stop of stops) stop();
  queries.clear();
});

import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { followComputerUpdate, type ComputerUpdateProgress } from "./computer-update.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

async function follow(
  stages: readonly ComputerUpdateProgress[],
  { error, waitMs = 0 }: { error?: Error; waitMs?: number } = {},
) {
  const seen: ComputerUpdateProgress[] = [];
  const lifetime = new AbortController();
  async function* request() {
    yield* stages;
    if (error) throw error;
  }
  const done = followComputerUpdate(request, lifetime.signal, (progress) => seen.push(progress));
  await vi.advanceTimersByTimeAsync(waitMs);
  lifetime.abort();
  await done;
  return seen;
}

test("a computer that restarts is not a failure until it stays away", async () => {
  const error = new Error("The Secure channel closed.");
  const stages = ["downloading", "installing"] as const;
  expect(await follow(stages, { error, waitMs: 60_000 })).toEqual(["checking", ...stages]);
  expect(await follow(stages, { error, waitMs: 4 * 60_000 })).toEqual([
    "checking",
    ...stages,
    "failed",
  ]);
});

test("an update that ended, or that the computer refused, says so at once", async () => {
  expect(await follow(["upToDate"], { waitMs: 4 * 60_000 })).toEqual(["checking", "upToDate"]);
  const refused = new DaemonRpcError(
    StatusCode.PERMISSION_DENIED,
    "remote_write_disabled",
    "Remote writes are off.",
  );
  expect(await follow([], { error: refused })).toEqual(["checking", "failed"]);
});

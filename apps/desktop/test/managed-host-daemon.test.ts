import { expect, test, vi } from "vitest";

import { ManagedHostDaemon } from "../src/managed-host-daemon.ts";

test("Desktop waits for a live legacy holder, installs once, and detaches without stopping service", async () => {
  vi.useFakeTimers();
  const legacy = { host: "desktop", pid: 501, startedAt: 1 } as const;
  const daemon = { host: "cli", pid: 502, startedAt: 2 } as const;
  const probe = vi
    .fn()
    .mockResolvedValueOnce(legacy)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValue(daemon);
  const readHolder = vi.fn().mockResolvedValueOnce(legacy).mockResolvedValue(undefined);
  const install = vi.fn().mockResolvedValue(undefined);
  const host = new ManagedHostDaemon({ probe, readHolder, install, onChange: vi.fn() });
  try {
    host.launch();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.serving).toBe(false);
    expect(install).not.toHaveBeenCalled();
    const serving = host.whenServing(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(5_000);
    await serving;
    expect(host.serving).toBe(true);
    expect(install).toHaveBeenCalledOnce();
    host.detach();
    const probes = probe.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(probe).toHaveBeenCalledTimes(probes);
    expect(install).toHaveBeenCalledOnce();
  } finally {
    host.detach();
    vi.useRealTimers();
  }
});

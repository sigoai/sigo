import { expect, test, vi } from "vitest";

import { ManagedHostDaemon } from "../src/managed-host-daemon.ts";

test("going offline preserves the registration and prevents Desktop from installing it again", async () => {
  vi.useFakeTimers();
  const daemon = { host: "cli", pid: 502, startedAt: 2 } as const;
  let holder: typeof daemon | undefined = daemon;
  const install = vi.fn(async () => {
    holder = daemon;
  });
  const persist = vi.fn();
  const options = {
    probe: async () => holder,
    readHolder: async () => holder,
    install,
    onChange: vi.fn(),
  };
  const command = vi.fn(async () => {
    holder = undefined;
  });
  const host = new ManagedHostDaemon({
    ...options,
    controls: { intent: "online", persist, command },
  });
  let reopened: ManagedHostDaemon | undefined;
  try {
    host.launch();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.serving).toBe(true);
    expect(await host.change("stop")).toBe(true);
    expect(command).toHaveBeenCalledWith("stop", expect.any(AbortSignal));
    expect(persist).toHaveBeenLastCalledWith("offline");
    expect(host.computerService?.status).toBe("offline");
    host.detach();

    reopened = new ManagedHostDaemon({
      ...options,
      controls: { intent: "offline", persist, command },
    });
    reopened.launch();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(install).not.toHaveBeenCalled();
    expect(reopened.computerService?.status).toBe("offline");
    expect(await reopened.change("start")).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(install).toHaveBeenCalledOnce();
    expect(reopened.serving).toBe(true);
  } finally {
    reopened?.detach();
    host.detach();
    vi.useRealTimers();
  }
});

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

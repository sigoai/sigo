import type { LayoutNode } from "@sigo/layout/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { remoteMountKey, remoteMountPolicy } from "./local-vt/remote-mounts.ts";
import { awaitRemoteTab } from "./use-remote-mounts.ts";
import { createWorkbenchStores } from "./workbench-stores.tsx";

// Waiting for a remote first screen (ADR-0028, SIGO-293) belongs to that open intent: if the user opens
// somewhere else meanwhile, neither a late first screen nor a timeout may switch the view (SIGO-305).

const pane = (terminal: string): LayoutNode => ({
  id: `p-${terminal}`,
  type: "block",
  content: { terminal },
});

let environment = 0;
function remoteTab() {
  environment += 1;
  const environmentId = `remote-${environment}`;
  const policy = remoteMountPolicy(environmentId);
  const lease = policy.lease(remoteMountKey("core", "t1"), () => {});
  return {
    environmentId,
    root: pane("t1"),
    firstScreen: () => policy.screenReady(remoteMountKey("core", "t1"), true),
    release: () => lease.release(),
  };
}

describe("远程第一屏的等待", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("第一屏到了才切过去", async () => {
    const tab = remoteTab();
    const present = vi.fn();
    const intent = new AbortController();
    expect(
      awaitRemoteTab(
        createWorkbenchStores(),
        tab.environmentId,
        "core",
        tab.root,
        present,
        intent.signal,
      ),
    ).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(present).not.toHaveBeenCalled();
    tab.firstScreen();
    await vi.advanceTimersByTimeAsync(0);
    expect(present).toHaveBeenCalledOnce();
    tab.release();
  });

  it("打开意图被后来的选择取代后，迟到的第一屏不再切过去", async () => {
    const tab = remoteTab();
    const present = vi.fn();
    const intent = new AbortController();
    expect(
      awaitRemoteTab(
        createWorkbenchStores(),
        tab.environmentId,
        "core",
        tab.root,
        present,
        intent.signal,
      ),
    ).toBe(true);
    intent.abort();
    tab.firstScreen();
    await vi.advanceTimersByTimeAsync(0);
    expect(present).not.toHaveBeenCalled();
    tab.release();
  });

  it("打开意图被取代后，等待到时也不切过去", async () => {
    const tab = remoteTab();
    const present = vi.fn();
    const intent = new AbortController();
    awaitRemoteTab(
      createWorkbenchStores(),
      tab.environmentId,
      "core",
      tab.root,
      present,
      intent.signal,
    );
    intent.abort();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(present).not.toHaveBeenCalled();
    tab.release();
  });
});

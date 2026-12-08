import type { LayoutDocument, LayoutNode } from "@sigo/layout/contract";
import { useLayoutEffect } from "react";

import { remoteMountKey, remoteMountPolicy } from "./local-vt/remote-mounts.ts";
import { paneTerminals } from "./tab-status.ts";
import type { WorkbenchStores } from "./workbench-stores.tsx";

// Workbench integration for local presentation of remote computers (ADR-0028 mount policy, SIGO-293):
// the active Space tells the mount policy which terminals to keep mounted, and switching to a remote
// terminal without its first screen waits -- keeping the previous main view until the full first frame arrives (the only wait in the system).

type Space = LayoutDocument["spaces"][number];

/** Register the active Space's terminals with this remote computer's mount policy; clear when leaving or disabling. */
export function useRemoteSpaceMounts(
  enabled: boolean,
  environmentId: string,
  coreId: string,
  space: Space | undefined,
): void {
  const keys = enabled && space ? spaceKeys(coreId, space) : "";
  useLayoutEffect(() => {
    if (!enabled) return;
    const policy = remoteMountPolicy(environmentId);
    policy.setSpace(new Set(keys ? keys.split("\n") : []), coreId);
    return () => policy.setSpace(new Set(), coreId);
  }, [enabled, environmentId, coreId, keys]);
}

/** Policy keys for all terminals in the Space, joined with newlines as a render-stable effect dependency. */
function spaceKeys(coreId: string, space: Space): string {
  const keys = new Set<string>();
  for (const { root } of space.tabs)
    for (const address of paneTerminals(root)) keys.add(remoteMountKey(coreId, address));
  return [...keys].join("\n");
}

/**
 * Decide whether switching to `root` needs to wait: returns false for an immediate same-frame switch when
 * all remote terminals in the tab already have their first screen locally; otherwise mounts them first,
 * invokes `present` once every first screen arrives (sync switch), and returns true. A new click cancels
 * the prior wait; aborting `intent` (the signal for this open intent) also cancels the wait so that if the
 * user opens somewhere else meanwhile (a local terminal or another Space), late first screens or timeouts
 * will not hijack the view.
 */
export function awaitRemoteTab(
  stores: WorkbenchStores,
  environmentId: string,
  coreId: string,
  root: LayoutNode | undefined,
  present: () => void,
  intent: AbortSignal,
): boolean {
  const { attachments } = stores;
  attachments.remoteWait?.abort();
  attachments.remoteWait = undefined;
  if (!root || intent.aborted) return false;
  const policy = remoteMountPolicy(environmentId);
  const keys = [...new Set(paneTerminals(root))].map((address) => remoteMountKey(coreId, address));
  if (keys.every((key) => policy.isReady(key))) {
    // Already-ready terminals still count as visited for LRU ordering.
    for (const key of keys) policy.visit(key);
    return false;
  }
  const controller = new AbortController();
  attachments.remoteWait = controller;
  const abort = () => controller.abort();
  intent.addEventListener("abort", abort, { once: true });
  // Do not strand the user on the old view if frames never arrive (finished terminal, computer disconnected): switch on timeout and let panes show their own state.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), REMOTE_FIRST_SCREEN_WAIT_MS);
  });
  controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  void Promise.race([policy.whenReady(keys, controller.signal), expired]).then((ready) => {
    clearTimeout(timer);
    intent.removeEventListener("abort", abort);
    if (attachments.remoteWait !== controller || controller.signal.aborted) return;
    attachments.remoteWait = undefined;
    if (ready) present();
  });
  return true;
}

/** Timeout for waiting on initial terminal frames. */
const REMOTE_FIRST_SCREEN_WAIT_MS = 5000;

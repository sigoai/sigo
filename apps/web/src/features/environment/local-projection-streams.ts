import { useSyncExternalStore } from "react";

const channelName = "sigo:local-workbench-windows";
const lockPrefix = channelName + "/";
let singleWindow = true;
const listeners = new Set<() => void>();

export function localProjectionStreams() {
  return singleWindow;
}

export function subscribeProjectionStreams(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLocalProjectionStreams() {
  return useSyncExternalStore(subscribeProjectionStreams, localProjectionStreams);
}

function publish(single: boolean) {
  if (singleWindow === single) return;
  singleWindow = single;
  for (const listener of listeners) listener();
}

function announce(channel: BroadcastChannel, leaving: string | null = null) {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel only broadcasts within the same origin and takes a single message argument.
  channel.postMessage(leaving);
}

/** Each local browser window holds a lock identifying its lifetime so multiple windows reserve HTTP/1.1 same-origin pool connections for terminal rendering, control, and input. */
export function registerLocalWindow() {
  if (!navigator.locks || typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(channelName);
  let revision = 0;
  const watched = new Set<string>();
  let current: { lock: string; lifetime: AbortController } | undefined;
  async function refresh(leaving?: string) {
    const check = ++revision;
    const { held } = await navigator.locks.query();
    if (!current || check !== revision) return;
    const peers = (held ?? []).flatMap(({ name, mode }) =>
      mode === "exclusive" &&
      name?.startsWith(lockPrefix) &&
      name !== current?.lock &&
      name !== leaving
        ? [name]
        : [],
    );
    publish(peers.length === 0);
    // Leave broadcast may not have arrived yet when a tab is closed directly; the shared lock resolves only after the peer's lifetime lock is released.
    for (const peer of peers) {
      if (watched.has(peer)) continue;
      watched.add(peer);
      void navigator.locks
        .request(peer, { mode: "shared", signal: current.lifetime.signal }, () => {})
        .then(
          () => refresh(),
          () => {},
        )
        .finally(() => watched.delete(peer));
    }
  }
  const check = () => void refresh();
  function start() {
    if (current) return;
    const lock = lockPrefix + crypto.randomUUID();
    const lifetime = new AbortController();
    current = { lock, lifetime };
    void navigator.locks
      .request(lock, async () => {
        if (lifetime.signal.aborted) return;
        announce(channel);
        check();
        await new Promise<void>((resolve) =>
          lifetime.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      })
      .then(() => {
        // Lock manager confirmed release; the original channel may have closed after route unmount.
        const notification = new BroadcastChannel(channelName);
        announce(notification);
        notification.close();
      });
  }
  function stop() {
    if (!current) return;
    const { lock, lifetime } = current;
    current = undefined;
    lifetime.abort();
    // When a page enters bfcache, the released lock callback may be frozen by the browser; exclude this lifetime upfront for other windows.
    announce(channel, lock);
  }
  channel.addEventListener(
    "message",
    ({ data }) => void refresh(typeof data === "string" ? data : undefined),
  );
  window.addEventListener("focus", check);
  window.addEventListener("pageshow", start);
  window.addEventListener("pagehide", stop);
  start();
  return () => {
    stop();
    channel.close();
    window.removeEventListener("focus", check);
    window.removeEventListener("pageshow", start);
    window.removeEventListener("pagehide", stop);
    publish(true);
  };
}

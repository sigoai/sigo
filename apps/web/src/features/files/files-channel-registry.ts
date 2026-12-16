import {
  createFilesChannelClient,
  FilesClientError,
  type FilesChannelClient,
  type FilesChannelStoreState,
} from "@sigo/files/client";
import {
  FILES_CHANNEL_PATH,
  MAX_FILES_FRAME_BYTES,
  type FilesChannelEndReason,
} from "@sigo/files/contract";
import { createStore } from "@sigo/state";

import { pageOrigin } from "../account/page-location.ts";
import { readDesktopBridge } from "../desktop/desktop-workbench.ts";
import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { RemoteAccessRefused } from "../environment/remote-access.ts";
import { openEnvironmentStreamTransport } from "../environment/stream-channel-transports.ts";
import { clearWebEnvironment, webAccess } from "../security/access-scopes.ts";

const clients = new Map<string, FilesChannelClient>();
const visibilityCleanups = new Map<string, () => void>();

function attachDocumentVisibility(key: string, client: FilesChannelClient): void {
  visibilityCleanups.get(key)?.();
  visibilityCleanups.delete(key);
  if (typeof document === "undefined") return;
  const sync = (): void => {
    client.setVisible?.(document.visibilityState === "visible");
  };
  sync();
  document.addEventListener("visibilitychange", sync);
  visibilityCleanups.set(key, () => {
    document.removeEventListener("visibilitychange", sync);
  });
}

function createLazyProtoLocalFilesClient(
  onEnd: (reason: FilesChannelEndReason) => void,
): FilesChannelClient {
  const store = createStore<FilesChannelStoreState>(() => ({
    status: "idle",
    endReason: undefined,
    watchingRoots: new Set(),
  }));
  let loaded: Promise<FilesChannelClient> | undefined;
  let inner: FilesChannelClient | undefined;
  let unsubInner: (() => void) | undefined;
  let disposed = false;
  let desiredVisible = true;
  const pendingOpenFiles = new Map<string, Set<string>>();

  function ensureInner(): Promise<FilesChannelClient> {
    if (disposed) {
      return Promise.reject(new FilesClientError("disconnected", "Files channel client disposed."));
    }
    if (!loaded) {
      loaded = Promise.all([
        import("@sigo/files/proto"),
        import("@sigo/secure-channel"),
        import("@sigo/relay/channel-client"),
      ]).then(
        ([
          { createProtoFilesChannelClient },
          { openLocalSession },
          { createLoopbackChannelCarrier },
        ]) => {
          const client = createProtoFilesChannelClient({
            connect: (signal) =>
              openLocalSession(
                createLoopbackChannelCarrier(new URL(pageOrigin()), signal),
                "initiator",
              ),
            closeSessionOnDispose: true,
            onEnd,
          });
          if (disposed) {
            client.dispose();
            throw new FilesClientError("disconnected", "Files channel client disposed.");
          }
          inner = client;
          if (!desiredVisible) client.setVisible?.(false);
          for (const [root, paths] of pendingOpenFiles) {
            for (const path of paths) {
              client.trackOpenFile?.(root, path);
            }
          }
          pendingOpenFiles.clear();
          const sync = (): void => {
            const next = client.store?.getState() ?? client.getState();
            store.setState({ ...store.getState(), ...next });
          };
          sync();
          unsubInner = client.subscribe(sync);
          return client;
        },
      );
    }
    return loaded;
  }

  return {
    openRoot: (reference, options) => ensureInner().then((c) => c.openRoot(reference, options)),
    openRootForFile: (target, options) =>
      ensureInner().then((c) => {
        if (!c.openRootForFile) {
          throw new FilesClientError("unavailable", "root.open_file is unavailable.");
        }
        return c.openRootForFile(target, options);
      }),
    openRootForSpace: (target, options) =>
      ensureInner().then((c) => {
        if (!c.openRootForSpace) {
          throw new FilesClientError("unavailable", "root.open_space is unavailable.");
        }
        return c.openRootForSpace(target, options);
      }),
    resolveTerminalPath: (reference, target, options) =>
      ensureInner().then((c) => {
        if (!c.resolveTerminalPath) {
          throw new FilesClientError("unavailable", "terminal.resolve is unavailable.");
        }
        return c.resolveTerminalPath(reference, target, options);
      }),
    listDir: (root, path, options) => ensureInner().then((c) => c.listDir(root, path, options)),
    readFile: (root, path, options) => ensureInner().then((c) => c.readFile(root, path, options)),
    readDiff: (root, path, options) => ensureInner().then((c) => c.readDiff(root, path, options)),
    search: (root, query, options) => ensureInner().then((c) => c.search(root, query, options)),
    watchRoot: (root, onEvent, options) =>
      ensureInner().then((c) => c.watchRoot(root, onEvent, options)),
    watchChanges: (root, onSnapshot, options) =>
      ensureInner().then((c) => c.watchChanges(root, onSnapshot, options)),
    setVisible(visible: boolean) {
      desiredVisible = visible;
      inner?.setVisible?.(visible);
    },
    trackOpenFile(root: string, path: string) {
      if (inner?.trackOpenFile) {
        return inner.trackOpenFile(root, path);
      }
      let set = pendingOpenFiles.get(root);
      if (!set) {
        set = new Set();
        pendingOpenFiles.set(root, set);
      }
      set.add(path);
      return () => {
        pendingOpenFiles.get(root)?.delete(path);
      };
    },
    store,
    isWatchingRoot: (root: string) => inner?.isWatchingRoot?.(root) ?? false,
    getState: store.getState,
    subscribe: store.subscribe,
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubInner?.();
      unsubInner = undefined;
      inner?.dispose();
      inner = undefined;
      store.setState({ ...store.getState(), status: "closed" });
      store.dispose();
    },
  };
}

/** Shared Files channel client for a target computer (one channel per client x Environment). */
export function getFilesChannelClient(envClient: EnvironmentClient): FilesChannelClient {
  const key = environmentKey(envClient.target);
  const existing = clients.get(key);
  if (existing && (envClient.access?.signal.aborted || existing.getState().status !== "closed")) {
    return existing;
  }
  const onEnd = (reason: FilesChannelEndReason): void => {
    if (reason === "access_revoked" && envClient.access) {
      void clearWebEnvironment(envClient.access, new RemoteAccessRefused("device_revoked"));
    }
    if (reason === "access_revoked" || reason === "protocol_error") {
      visibilityCleanups.get(key)?.();
      visibilityCleanups.delete(key);
    }
  };
  const isHttpLoopback = envClient.target.via === "local" && /^https?:/i.test(pageOrigin());
  const created =
    envClient.target.via === "local" && (!readDesktopBridge() || isHttpLoopback)
      ? createLazyProtoLocalFilesClient(onEnd)
      : createFilesChannelClient({
          connect: (events) =>
            openEnvironmentStreamTransport(
              envClient,
              FILES_CHANNEL_PATH,
              MAX_FILES_FRAME_BYTES,
              "bulk",
              events,
            ),
          onEnd,
        });
  clients.set(key, created);
  if (envClient.access?.signal.aborted) created.dispose();
  else {
    attachDocumentVisibility(key, created);
    if (envClient.access)
      webAccess.track(envClient.access, () => disposeFilesChannelClient(envClient));
  }
  return created;
}

/** Dispose and remove a cached Files channel client (e.g. on sign-out or test teardown). */
export function disposeFilesChannelClient(envClient: EnvironmentClient): void {
  const key = environmentKey(envClient.target);
  visibilityCleanups.get(key)?.();
  visibilityCleanups.delete(key);
  const existing = clients.get(key);
  if (!existing) return;
  clients.delete(key);
  existing.dispose();
}

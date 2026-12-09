import { createFilesChannelClient, type FilesChannelClient } from "@sigo/files/client";
import {
  FILES_CHANNEL_PATH,
  FILES_CHANNEL_PROTOCOL,
  MAX_FILES_FRAME_BYTES,
} from "@sigo/files/contract";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { requestDesktopStreamLink } from "../desktop/stream-channel-link.ts";
import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { RemoteAccessRefused } from "../environment/remote-access.ts";
import {
  openLocalStreamTransport,
  openRelayStreamTransport,
  type StreamChannelRoute,
} from "../environment/stream-channel-transports.ts";
import { clearWebEnvironment, webAccess } from "../security/access-scopes.ts";

// One multiplexed Files channel per (client, Environment) across loopback WebSocket,
// Desktop hosted MessagePort, and Relay end-to-end encrypted streaming tunnel (ADR-0038, SIGO-420).

const FILES_ROUTE: StreamChannelRoute = {
  path: FILES_CHANNEL_PATH,
  protocol: FILES_CHANNEL_PROTOCOL,
  maxMessageBytes: MAX_FILES_FRAME_BYTES,
  label: "Files",
};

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

/** Shared Files channel client for a target computer (one channel per client x Environment). */
export function getFilesChannelClient(
  envClient: EnvironmentClient,
  desktop?: DesktopWorkbench,
): FilesChannelClient {
  const key = environmentKey(envClient.target);
  const existing = clients.get(key);
  if (existing && (envClient.access?.signal.aborted || existing.getState().status !== "closed")) {
    return existing;
  }
  const created = createFilesChannelClient({
    connect: (events) =>
      envClient.target.via === "local"
        ? openLocalStreamTransport(
            FILES_ROUTE,
            events,
            desktop && requestDesktopStreamLink(desktop, "files"),
          )
        : openRelayStreamTransport(envClient, FILES_ROUTE, events),
    onEnd: (reason) => {
      if (reason === "access_revoked" && envClient.access) {
        void clearWebEnvironment(envClient.access, new RemoteAccessRefused("device_revoked"));
      }
      if (reason === "access_revoked" || reason === "protocol_error") {
        visibilityCleanups.get(key)?.();
        visibilityCleanups.delete(key);
      }
    },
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

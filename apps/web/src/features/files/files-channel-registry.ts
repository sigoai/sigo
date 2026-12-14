import { createFilesChannelClient, type FilesChannelClient } from "@sigo/files/client";
import { FILES_CHANNEL_PATH, MAX_FILES_FRAME_BYTES } from "@sigo/files/contract";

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

/** Shared Files channel client for a target computer (one channel per client x Environment). */
export function getFilesChannelClient(envClient: EnvironmentClient): FilesChannelClient {
  const key = environmentKey(envClient.target);
  const existing = clients.get(key);
  if (existing && (envClient.access?.signal.aborted || existing.getState().status !== "closed")) {
    return existing;
  }
  const created = createFilesChannelClient({
    connect: (events) =>
      openEnvironmentStreamTransport(
        envClient,
        FILES_CHANNEL_PATH,
        MAX_FILES_FRAME_BYTES,
        "bulk",
        events,
      ),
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

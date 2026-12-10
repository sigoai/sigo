import { createFilesChannelClient, type FilesChannelClient } from "@sigo/files/client";

import type { EnvironmentConnection } from "./environment/connection.ts";
import { openObserveTransport } from "./observe-transport.ts";
import { clearMobileEnvironment } from "./security/access-scopes.ts";

// Files on the phone, for Chat's `@` picker (SIGO-501): one multiplexed Files channel per computer connection, through
// the Relay tunnel like Chat.

const clients = new Map<EnvironmentConnection, FilesChannelClient>();

/** The Files channel client for a computer connection; it connects on its first request. */
export function filesClientFor(environment: EnvironmentConnection): FilesChannelClient {
  const existing = clients.get(environment);
  if (existing) return existing;
  const created = createFilesChannelClient({
    connect: (events) => openObserveTransport(environment, "files", events),
    onEnd: (reason) => {
      if (reason === "access_revoked" && environment.access)
        void clearMobileEnvironment(environment.access);
    },
  });
  clients.set(environment, created);
  return created;
}

/** Close every Files channel (sign-out). */
export function forgetFilesClients(): void {
  for (const client of clients.values()) client.dispose();
  clients.clear();
}

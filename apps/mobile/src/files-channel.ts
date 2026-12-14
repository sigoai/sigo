import { createFilesChannelClient, type FilesChannelClient } from "@sigo/files/client";

import type { EnvironmentConnection } from "./environment/connection.ts";
import { openObserveTransport } from "./observe-transport.ts";
import { clearMobileEnvironment } from "./security/access-scopes.ts";

// The Chat file picker uses a multiplexed Files stream on the Computer's Secure channel.

const clients = new WeakMap<EnvironmentConnection, FilesChannelClient>();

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
  const signal = environment.access?.signal;
  if (signal?.aborted) created.dispose();
  else signal?.addEventListener("abort", () => created.dispose(), { once: true });
  clients.set(environment, created);
  return created;
}

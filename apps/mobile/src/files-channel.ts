import { createFilesClient, type FilesChannelClient } from "@sigo/files/client";

import type { EnvironmentConnection } from "./environment/connection.ts";
import { clearMobileEnvironment } from "./security/access-scopes.ts";

// The Files client for one computer connection; it opens its first operation over FilesService.

const clients = new WeakMap<EnvironmentConnection, FilesChannelClient>();

/** The Files client for a computer connection; it uses the connection's gated RPC client. */
export function filesClientFor(environment: EnvironmentConnection): FilesChannelClient {
  const existing = clients.get(environment);
  if (existing) return existing;
  const created = createFilesClient({
    rpc: environment.rpc,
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

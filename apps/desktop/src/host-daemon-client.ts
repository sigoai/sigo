import type { HostDaemonHolder } from "@sigo/environment/contract";

import { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";

/**
 * Check whether a Host daemon already serves the state directory (typically one started by the `sigo` CLI) by
 * reading its status over the Unix socket, and return the single-instance lock holder. Returns undefined when
 * none answers.
 */
export async function findServingHostDaemon(
  stateDirectory: string,
  signal: AbortSignal,
  appVersion?: string,
  openCarrier?: (
    dir: string,
    signal: AbortSignal,
  ) => Promise<import("@sigo/secure-channel").Carrier> | import("@sigo/secure-channel").Carrier,
): Promise<HostDaemonHolder | undefined> {
  const connection = new DesktopUnixDaemonConnection({
    stateDirectory,
    ...(appVersion && { appVersion }),
    ...(openCarrier && { openCarrier }),
  });
  try {
    return await connection.holder(signal);
  } catch {
    // No Rust Host daemon serving on the Unix socket yet.
    return undefined;
  } finally {
    connection.close();
  }
}

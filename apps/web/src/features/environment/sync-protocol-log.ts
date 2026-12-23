import type { SyncProtocolError } from "@sigo/sync-client";

/** Logs synced data this client could not read, with the complete validation failure in development. */
export function logSyncProtocolError(scope: string, error: SyncProtocolError): void {
  const { source, collection, entityId, path, contractVersion, cause } = error;
  const summary = `[sync] ${scope}: unreadable ${source} data in ${collection ?? "the sync stream"}`;
  const details = { entityId, path, contractVersion };
  console.error(summary, import.meta.env.DEV ? { ...details, cause } : details);
}

import { deleteSyncReplica, readGlobalIndexedDb } from "./sync-idb-factory.ts";

const DB_PREFIX = "sigo-sync:v1:";
const REGISTRY_PREFIX = "sigo:sync-replica:v1:";

export interface SyncScope {
  readonly serviceOrigin: string;
  readonly accountId: string;
  readonly kind: string;
  readonly id: string;
}

function serviceDbPrefix(serviceOrigin: string): string {
  return DB_PREFIX + encodeURIComponent(serviceOrigin) + ":";
}

export function syncDbName(scope: SyncScope): string {
  return (
    serviceDbPrefix(scope.serviceOrigin) +
    [scope.accountId, scope.kind, scope.id].map(encodeURIComponent).join(":")
  );
}

function readScope(name: string, serviceOrigin: string): SyncScope | undefined {
  const parts = name.slice(serviceDbPrefix(serviceOrigin).length).split(":");
  const [accountId, kind, id] = parts;
  if (parts.length !== 3 || !accountId || !kind || !id) return undefined;
  try {
    return {
      serviceOrigin,
      accountId: decodeURIComponent(accountId),
      kind: decodeURIComponent(kind),
      id: decodeURIComponent(id),
    };
  } catch {
    return undefined;
  }
}

/** Register one key per replica so concurrent tabs can register distinct databases independently. */
export function rememberSyncReplica(scope: SyncScope): void {
  try {
    globalThis.localStorage?.setItem(REGISTRY_PREFIX + syncDbName(scope), "1");
  } catch {
    // IndexedDB enumeration also finds replicas where localStorage is unavailable.
  }
}

export async function eraseSyncReplicas(
  serviceOrigin: string,
  matches: (scope: SyncScope) => boolean = () => true,
): Promise<void> {
  const prefix = serviceDbPrefix(serviceOrigin);
  const registryPrefix = REGISTRY_PREFIX + prefix;
  const names = new Set<string>();
  try {
    const storage = globalThis.localStorage;
    for (let index = 0; index < (storage?.length ?? 0); index += 1) {
      const key = storage?.key(index);
      if (key?.startsWith(registryPrefix)) names.add(key.slice(REGISTRY_PREFIX.length));
    }
  } catch {
    // Some runtimes block localStorage while allowing IndexedDB.
  }
  try {
    const factory = readGlobalIndexedDb();
    if (typeof factory?.databases === "function") {
      for (const { name } of await factory.databases()) {
        if (name?.startsWith(prefix)) names.add(name);
      }
    }
  } catch {
    // The localStorage registry covers engines without IndexedDB enumeration.
  }
  await Promise.all(
    [...names].map(async (dbName) => {
      const scope = readScope(dbName, serviceOrigin);
      if (!scope || !matches(scope)) return;
      await deleteSyncReplica({ dbName });
      try {
        globalThis.localStorage?.removeItem(REGISTRY_PREFIX + dbName);
      } catch {
        // Repeating deletion is safe if a stale registry entry remains.
      }
    }),
  );
}

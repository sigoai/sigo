export { createStore, type ManagedStore, type StoreOptions } from "./store.ts";
export type { StateCreator, StoreApi } from "zustand/vanilla";
export { createKeyedStore, type KeyedStore, type KeyedStoreOptions } from "./keyed-store.ts";
export {
  createPersistedStore,
  PersistedStoreError,
  type PersistedStore,
  type PersistedStoreOptions,
  type PersistenceKey,
  type SyncKeyValueStorage,
} from "./persisted-store.ts";
export { remoteEnvironmentKey, type AccessScopeCleanup } from "./access-scope.ts";
export {
  createAccessFenceLifecycle,
  type AccessFenceEntry,
  type AccessFenceState,
  type AccessFenceStore,
  type AccessLifecycle,
  type AccessLifecycleCoordinator,
} from "./access-lifecycle.ts";

export {
  decodeOfflineSnapshot,
  encodeOfflineSnapshot,
  OFFLINE_SNAPSHOT_SCHEMA_VERSION,
  offlineSnapshotBytes,
  offlineSnapshotKey,
  offlineSnapshotMatches,
  offlineSnapshotTtl,
  type OfflineSnapshot,
  type OfflineSnapshotCursor,
  type OfflineSnapshotScope,
} from "./offline-snapshot.ts";

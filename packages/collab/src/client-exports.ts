export type {
  CollabAwarenessUser,
  CollabCaretProvider,
  CollabConnectWebSocket,
  CollabConnectionStatus,
  CollabCursorSelection,
  CollabDocumentSession,
  CollabPersistenceError,
  CollabRemotePresence,
  CollabSessionError,
  CollabSizeState,
  CollabSyncError,
  CollabSyncState,
  CollabWebSocket,
  OpenCollabDocumentOptions,
} from "./client-support.ts";

// React-free client collaboration engine (ADR-0060/0069):
// The sole client module allowed to touch Yjs directly. Opens a rich-text body against `CollabRoom`
// on the API origin (`/v1/workspaces/:id/rooms/:roomId`), persists Yjs state + room generation +
// last-synced base in IndexedDB for offline editing and safe 3-way replay after room compaction,
// manages awareness presence, and isolates local-only undo.

export {
  subscribeCollabScopes,
  collabScopeKey,
  bindCollabWorkspace,
  type CollabScope,
  listCollabDrafts,
  type CollabDraftRef,
  COLLAB_IDB_NAME,
  COLLAB_IDB_VERSION,
  clearAllCollabStorage,
  clearWorkspaceCollabStorage,
  createIndexedDbCollabPersistence,
  deleteCollabDocumentStorage,
  hasLocalCollabDocument,
  type CollabPersistedDocument,
  type CollabPersistencePort,
} from "./client-persistence.ts";

export {
  listLocalCollabDocumentBodies,
  type LocalCollabDocumentBody,
} from "./client-local-bodies.ts";
export {
  CollabOfflineSyncError,
  syncOfflineCollabDocument,
  type CollabOfflineSyncResult,
  type SyncOfflineCollabDocumentOptions,
} from "./client-offline-sync.ts";
export * from "./client-revisions.ts";
export {
  createCollabBindingExtensions,
  persistLocalCollabMarkdown,
  sanitizeCollabCaretColor,
  type CollabBindingExtensionsOptions,
} from "./client-bindings.ts";
export { reviewCollabDraft, type CollabDraftReview } from "./client-recovery.ts";

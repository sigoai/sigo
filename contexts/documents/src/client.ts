export { listDocumentBacklinks } from "./client/document-backlinks-client.ts";
export {
  DOCUMENT_SYNC_COLLECTIONS,
  documentAnchorsDescriptor,
  documentsCollectionDescriptor,
} from "./client/document-collections.ts";
export {
  createDocumentOptimistically,
  deleteDocumentOptimistically,
  moveDocumentOptimistically,
  restoreDocumentOptimistically,
  setDocumentIconOptimistically,
  setDocumentProjectOptimistically,
  type DeleteDocumentOptimisticallyHandle,
  type RestoreDocumentOptimisticallyHandle,
} from "./client/document-client.ts";
export {
  DocumentSearchError,
  searchWorkspaceDocuments,
  type SearchWorkspaceDocumentsOptions,
} from "./client/document-search-client.ts";
export {
  createWorkspaceDocumentSearchIndex,
  type CreateWorkspaceDocumentSearchIndexOptions,
  type WorkspaceDocumentSearchIndex,
} from "./client/document-search-index.ts";
export {
  DOCUMENT_OFFLINE_REASONS_DB_NAME,
  DOCUMENT_OFFLINE_REASONS_DB_VERSION,
  DOCUMENT_OFFLINE_REASONS_STORE_NAME,
  clearAllDocumentOfflineReasons,
  clearWorkspaceDocumentOfflineReasons,
  createIndexedDbDocumentOfflineReasonsPersistence,
  documentOfflineDownloadStateSchema,
  documentOfflineReasonKey,
  getDefaultDocumentOfflineReasonsPersistence,
  type DocumentOfflineDownloadState,
  type DocumentOfflineReasonRecord,
  type DocumentOfflineReasonsPersistencePort,
} from "./client/document-offline-reasons-persistence.ts";
export {
  DOCUMENT_OFFLINE_RECENT_MAX_AGE_MS,
  DOCUMENT_OFFLINE_RECENT_MAX_COUNT,
  createWorkspaceDocumentOfflineReasonsStore,
  hasAnyOfflineReason,
  isDocumentOfflineReady,
  type CreateWorkspaceDocumentOfflineReasonsStoreOptions,
  type DocumentOfflineMutationResult,
  type DocumentOfflineOpenResult,
  type WorkspaceDocumentOfflineReasonsStore,
} from "./client/document-offline-reasons.ts";
export {
  DOCUMENT_SEARCH_INDEX_DB_NAME,
  DOCUMENT_SEARCH_INDEX_DB_VERSION,
  DOCUMENT_SEARCH_INDEX_SCHEMA_VERSION,
  DOCUMENT_SEARCH_INDEX_STORE_NAME,
  clearAllDocumentSearchIndexes,
  clearWorkspaceDocumentSearchIndex,
  createIndexedDbDocumentSearchPersistence,
  getDefaultDocumentSearchPersistence,
  type DocumentSearchIndexPersistencePort,
  type PersistedDocumentSearchIndex,
} from "./client/document-search-persistence.ts";

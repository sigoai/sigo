export { listDocumentBacklinks } from "./client/document-backlinks-client.ts";
export {
  DOCUMENT_SYNC_COLLECTIONS,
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

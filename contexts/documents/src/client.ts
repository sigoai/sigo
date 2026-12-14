export {
  DOCUMENT_SYNC_COLLECTIONS,
  documentsCollectionDescriptor,
} from "./client/document-collections.ts";
export {
  createDocumentOptimistically,
  deleteDocumentOptimistically,
  restoreDocumentOptimistically,
  setDocumentProjectOptimistically,
  type DeleteDocumentOptimisticallyHandle,
  type RestoreDocumentOptimisticallyHandle,
} from "./client/document-client.ts";

export {
  orderDocumentSearchWorkspaces,
  searchDocumentsAcrossWorkspaces,
  type DocumentSearchWorkspace,
  type SearchDocumentsAcrossWorkspacesOptions,
} from "./server/document-search-fanout.ts";
export {
  deleteDocumentSearchIndex,
  handleSearchDocumentsQuery,
  upsertDocumentSearchIndex,
} from "./server/document-search-index.ts";
export { createWorkspaceDocumentsModule } from "./server/workspace-documents.ts";
export { documentComments } from "./server/document-comments.ts";

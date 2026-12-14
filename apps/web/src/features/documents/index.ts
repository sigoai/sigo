export {
  ensureDocumentSearchIndexHydrated,
  eraseAllDocumentSearchIndexes,
  eraseWorkspaceDocumentSearchIndex,
  flushWorkspaceDocumentSearchIndex,
  searchLocalDocumentIndexes,
  syncWorkspaceDocumentSearchMetadata,
  upsertWorkspaceDocumentSearchBody,
} from "./document-search-registry.ts";
export {
  DOCUMENT_SEARCH_DEBOUNCE_MS,
  useDocumentSearchSource,
  type DocumentSearchSource,
  type DocumentSearchSourceInput,
} from "./document-search-source.ts";
export {
  WorkspaceDocumentsView,
  WorkspaceNewDocumentButton,
  type WorkspaceDocumentsViewProps,
} from "./workspace-documents-view.tsx";
export { DocumentRowMenu, type DocumentRowMenuProps } from "./document-row-menu.tsx";
export {
  DOCUMENT_ICON_OPTIONS,
  DocumentIcon,
  DocumentIconDialog,
  type DocumentIconOption,
} from "./document-icons.tsx";
export {
  DOCUMENT_TREE_EXPANDED_STORAGE_PREFIX,
  clearAllExpandedDocumentIds,
  clearExpandedDocumentIds,
  readExpandedDocumentIds,
  writeExpandedDocumentIds,
} from "./document-tree-storage.ts";
export {
  computeDocumentDropTarget,
  computeDocumentMovePayload,
  computeMoveIntoParentPayload,
  type DocumentDropPosition,
  type DocumentDropTarget,
} from "./document-tree-dnd.ts";
export {
  activeDocuments,
  buildDocumentTree,
  displayDocumentTitle,
  documentAncestorIds,
  documentBreadcrumb,
  type DocumentTreeNode,
} from "./document-tree-model.ts";
export {
  DOCUMENT_PRESENCE_COLORS,
  createJoinOrderPresencePalette,
  formatRelativeEditedTime,
  projectRemoteCollaborators,
  type DocumentPresenceEntry,
  type JoinOrderPresencePalette,
} from "./document-presence.ts";

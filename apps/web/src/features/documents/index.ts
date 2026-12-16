export {
  ensureDocumentOfflineReasonsHydrated,
  eraseAllDocumentOfflineReasons,
  eraseWorkspaceDocumentOfflineReasons,
  isDocumentAvailableOfflineReady,
  isDocumentPinnedOffline,
  markDocumentOfflineDownloadComplete,
  reconcileWorkspaceDocumentOfflineTree,
  recordDocumentOpenedOffline,
  syncRetainedWorkspaceDocuments,
  toggleDocumentAvailableOffline,
} from "./document-offline-manager.ts";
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
export {
  TableControlsToolbar,
  withCollabBlockViews,
  type TableControlsToolbarProps,
} from "./collab-block-views.tsx";
export {
  CODE_BLOCK_LANGUAGE_OPTIONS,
  collabCodeHighlightPluginKey,
  createCollabCodeHighlightPlugin,
} from "./collab-code-highlight.ts";
export {
  DOCUMENT_SLASH_GROUPS,
  DOCUMENT_SLASH_ITEMS,
  DocumentSlashMenu,
  applyDocumentSlashItem,
  filterDocumentSlashItems,
  findDocumentSlashCommand,
  type ActiveDocumentSlashCommand,
  type DocumentSlashBlockId,
  type DocumentSlashGroup,
  type DocumentSlashItem,
  type DocumentSlashMenuProps,
} from "./document-slash-menu.tsx";
export {
  CollabMentionNavigationProvider,
  WorkspaceMentionNavigationProvider,
  useOptionalCollabMentionNavigation,
  type CollabMentionNavigation,
} from "./collab-mention-context.tsx";
export { DocumentBacklinks, type DocumentBacklinksProps } from "./document-backlinks.tsx";
export {
  MENTION_PICKER_GROUPS,
  DocumentMentionMenu,
  WorkspaceMentionPickerBridge,
  applyMentionItem,
  buildMentionPickerItems,
  findActiveMentionCommand,
  type ActiveMentionCommand,
  type DocumentMentionMenuProps,
  type EditorMentionHandle,
  type MentionPickerGroup,
  type MentionPickerItem,
  type WorkspaceMentionPickerBridgeProps,
} from "./document-mention-menu.tsx";

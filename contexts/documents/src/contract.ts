export {
  CREATE_DOCUMENT_MUTATION,
  DOCUMENTS_COLLECTION,
  GET_DOCUMENT_QUERY,
  LIST_DOCUMENTS_QUERY,
  SET_DOCUMENT_PROJECT_MUTATION,
  createDocumentInputSchema,
  createDocumentResultSchema,
  createWorkspaceDocument,
  setDocumentProjectInputSchema,
  workspaceDocumentListItemSchema,
  workspaceDocumentSchema,
  type CreateDocumentInput,
  type SetDocumentProjectInput,
  type WorkspaceDocument,
  type WorkspaceDocumentListItem,
} from "./document-contract.ts";

export { documentPaletteItems, OPEN_DOCUMENT_COMMAND } from "./palette-items.ts";

import {
  DOCUMENT_COMMENT_ANCHORS_COLLECTION,
  documentCommentAnchorRowSchema,
} from "@sigo/comments/contract";
import type { WorkspaceSyncContractPart } from "@sigo/workspaces/contract";

import {
  CREATE_DOCUMENT_MUTATION,
  DELETE_DOCUMENT_MUTATION,
  DOCUMENTS_COLLECTION,
  MOVE_DOCUMENT_MUTATION,
  RESTORE_DOCUMENT_MUTATION,
  SET_DOCUMENT_ICON_MUTATION,
  SET_DOCUMENT_PROJECT_MUTATION,
  createDocumentInputSchema,
  createDocumentResultSchema,
  deleteDocumentInputSchema,
  deleteDocumentResultSchema,
  moveDocumentInputSchema,
  moveDocumentResultSchema,
  restoreDocumentInputSchema,
  restoreDocumentResultSchema,
  setDocumentIconInputSchema,
  setDocumentProjectInputSchema,
  workspaceDocumentListItemSchema,
} from "./document-contract.ts";

/** Document rows and mutations in the Workspace sync contract. */
export const DOCUMENTS_SYNC_CONTRACT: WorkspaceSyncContractPart = {
  collections: {
    [DOCUMENT_COMMENT_ANCHORS_COLLECTION]: documentCommentAnchorRowSchema,
    [DOCUMENTS_COLLECTION]: workspaceDocumentListItemSchema,
  },
  mutations: {
    [CREATE_DOCUMENT_MUTATION]: {
      input: createDocumentInputSchema,
      result: createDocumentResultSchema,
    },
    [MOVE_DOCUMENT_MUTATION]: {
      input: moveDocumentInputSchema,
      result: moveDocumentResultSchema,
    },
    [SET_DOCUMENT_ICON_MUTATION]: {
      input: setDocumentIconInputSchema,
      result: createDocumentResultSchema,
    },
    [SET_DOCUMENT_PROJECT_MUTATION]: {
      input: setDocumentProjectInputSchema,
      result: createDocumentResultSchema,
    },
    [DELETE_DOCUMENT_MUTATION]: {
      input: deleteDocumentInputSchema,
      result: deleteDocumentResultSchema,
    },
    [RESTORE_DOCUMENT_MUTATION]: {
      input: restoreDocumentInputSchema,
      result: restoreDocumentResultSchema,
    },
  },
};

import { z } from "zod";

import {
  documentIdSchema,
  documentShortIdFromId,
  documentShortIdSchema,
  documentSortKeySchema,
  generateTrailingSortKey,
} from "./document-ids.ts";

// Shared Document contract types & Zod schemas (ADR-0069).
// Sync rows (`WorkspaceDocumentListItem`) carry tree & metadata ONLY (no derived body markdown).
// `WorkspaceDocument` (returned by `documents.get`) joins metadata with derived `document_contents`.

export const DOCUMENTS_COLLECTION = "documents" as const;
export const CREATE_DOCUMENT_MUTATION = "documents.create" as const;
export const SET_DOCUMENT_PROJECT_MUTATION = "documents.set_project" as const;

export const LIST_DOCUMENTS_QUERY = "documents.list" as const;
export const GET_DOCUMENT_QUERY = "documents.get" as const;

export interface CreateDocumentInput {
  id: string;
  title: string;
  parentId?: string | undefined;
  projectId?: string | undefined;
  sortKey?: string | undefined;
  icon?: string | null | undefined;
}

// A type alias (not an interface) so list rows fit `Record<string, unknown>` sync collections.
export type WorkspaceDocumentListItem = {
  id: string;
  shortId: string;
  parentId: string | null;
  sortKey: string;
  projectId: string | null;
  title: string;
  icon: string | null;
  createdBy: string | null;
  lastEditedBy: string | null;
  lastEditedAt: number | null;
  deletedAt: number | null;
  deletedBy: string | null;
  deletedByName: string | null;
  deleteRootId: string | null;
  createdAt: number;
  updatedAt: number;
};

export type WorkspaceDocument = WorkspaceDocumentListItem & {
  markdown: string;
  plainText: string;
  blockCount: number;
  wordCount: number;
  revisionNumber: number;
};

export const createDocumentInputSchema: z.ZodType<CreateDocumentInput> = z.object({
  id: documentIdSchema,
  title: z.string().trim().max(256),
  parentId: documentIdSchema.optional(),
  projectId: documentIdSchema.optional(),
  sortKey: documentSortKeySchema.optional(),
  icon: z.string().trim().min(1).max(64).nullable().optional(),
});

export interface SetDocumentProjectInput {
  id: string;
  projectId: string | null;
}

export const setDocumentProjectInputSchema: z.ZodType<SetDocumentProjectInput> = z.object({
  id: documentIdSchema,
  projectId: documentIdSchema.nullable(),
});

const documentListItem = z.object({
  id: documentIdSchema,
  shortId: documentShortIdSchema,
  parentId: documentIdSchema.nullable(),
  sortKey: documentSortKeySchema,
  projectId: documentIdSchema.nullable().default(null),
  title: z.string(),
  icon: z.string().nullable().default(null),
  createdBy: z.string().nullable().default(null),
  lastEditedBy: z.string().nullable().default(null),
  lastEditedAt: z.number().int().nullable().default(null),
  deletedAt: z.number().int().nullable().default(null),
  deletedBy: z.string().nullable().default(null),
  deletedByName: z.string().nullable().default(null),
  deleteRootId: documentIdSchema.nullable().default(null),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});

export const workspaceDocumentListItemSchema: z.ZodType<WorkspaceDocumentListItem> =
  documentListItem;

export const workspaceDocumentSchema: z.ZodType<WorkspaceDocument> = documentListItem.extend({
  markdown: z.string(),
  plainText: z.string().default(""),
  blockCount: z.number().int().nonnegative().default(0),
  wordCount: z.number().int().nonnegative().default(0),
  revisionNumber: z.number().int().nonnegative().default(0),
});

export const createDocumentResultSchema: z.ZodType<{ document: WorkspaceDocumentListItem }> =
  z.object({
    document: workspaceDocumentListItemSchema,
  });

export function createWorkspaceDocumentListItem(
  input: CreateDocumentInput,
  now: number,
  actorAccountId: string | null = null,
): WorkspaceDocumentListItem {
  return {
    id: input.id,
    shortId: documentShortIdFromId(input.id),
    parentId: input.parentId ?? null,
    sortKey: input.sortKey ?? generateTrailingSortKey(null),
    projectId: input.projectId ?? null,
    title: input.title,
    icon: input.icon ?? null,
    createdBy: actorAccountId,
    lastEditedBy: actorAccountId,
    lastEditedAt: now,
    deletedAt: null,
    deletedBy: null,
    deletedByName: null,
    deleteRootId: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function createWorkspaceDocument(
  input: CreateDocumentInput,
  now: number,
  actorAccountId: string | null = null,
): WorkspaceDocument {
  return {
    ...createWorkspaceDocumentListItem(input, now, actorAccountId),
    markdown: "",
    plainText: "",
    blockCount: 0,
    wordCount: 0,
    revisionNumber: 0,
  };
}

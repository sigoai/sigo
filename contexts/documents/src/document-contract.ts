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
export const MOVE_DOCUMENT_MUTATION = "documents.move" as const;
export const SET_DOCUMENT_ICON_MUTATION = "documents.set_icon" as const;
export const SET_DOCUMENT_PROJECT_MUTATION = "documents.set_project" as const;
export const DELETE_DOCUMENT_MUTATION = "documents.delete" as const;
export const RESTORE_DOCUMENT_MUTATION = "documents.restore" as const;

export const deletedDocumentConflictDataSchema: z.ZodObject<{
  reason: z.ZodLiteral<"document_deleted">;
  documentId: typeof documentIdSchema;
}> = z.object({
  reason: z.literal("document_deleted"),
  documentId: documentIdSchema,
});
export type DeletedDocumentConflictData = z.infer<typeof deletedDocumentConflictDataSchema>;

export const LIST_DOCUMENTS_QUERY = "documents.list" as const;
export const GET_DOCUMENT_QUERY = "documents.get" as const;
export const LIST_TRASH_DOCUMENTS_QUERY = "documents.list_trash" as const;
export const DOCUMENT_TREE_CHECKSUM_QUERY = "documents.tree_checksum" as const;

/** Deleted Documents stay in Trash for 30 days before permanent purge (ADR-0069). */
export const DOCUMENT_RESTORE_WINDOW_MS: number = 30 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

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

export const documentIconSchema: z.ZodType<string> = z.string().trim().min(1).max(64);

export const createDocumentInputSchema: z.ZodType<CreateDocumentInput> = z.object({
  id: documentIdSchema,
  title: z.string().trim().max(256),
  parentId: documentIdSchema.optional(),
  projectId: documentIdSchema.optional(),
  sortKey: documentSortKeySchema.optional(),
  icon: documentIconSchema.nullable().optional(),
});

export interface MoveDocumentInput {
  id: string;
  parentId: string | null;
  sortKey: string;
}

export const moveDocumentInputSchema: z.ZodType<MoveDocumentInput> = z.object({
  id: documentIdSchema,
  parentId: documentIdSchema.nullable(),
  sortKey: documentSortKeySchema,
});

export interface SetDocumentIconInput {
  id: string;
  icon: string | null;
}

export const setDocumentIconInputSchema: z.ZodType<SetDocumentIconInput> = z.object({
  id: documentIdSchema,
  icon: documentIconSchema.nullable(),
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

export const moveDocumentResultSchema: z.ZodType<{
  document: WorkspaceDocumentListItem;
  treeChecksum: string;
}> = z.object({
  document: workspaceDocumentListItemSchema,
  treeChecksum: z.string().min(1),
});

export interface DeleteDocumentInput {
  id: string;
}

export interface DeleteDocumentResult {
  document: WorkspaceDocumentListItem;
  deletedIds: string[];
  nestedCount: number;
}

export interface RestoreDocumentInput {
  id: string;
}

export interface RestoreDocumentResult {
  document: WorkspaceDocumentListItem;
  restoredIds: string[];
  nestedCount: number;
  movedToTopLevel: boolean;
  formerParentTitle: string | null;
}

export interface TrashDocumentItem {
  document: WorkspaceDocumentListItem;
  nestedCount: number;
  deletedBy: string | null;
  deletedByName: string | null;
  deletedAt: number;
  daysRemaining: number;
  canRestore: boolean;
}

export const deleteDocumentInputSchema: z.ZodType<DeleteDocumentInput> = z.object({
  id: documentIdSchema,
});

export const deleteDocumentResultSchema: z.ZodType<DeleteDocumentResult> = z.object({
  document: workspaceDocumentListItemSchema,
  deletedIds: z.array(documentIdSchema),
  nestedCount: z.number().int().nonnegative(),
});

export const restoreDocumentInputSchema: z.ZodType<RestoreDocumentInput> = z.object({
  id: documentIdSchema,
});

export const restoreDocumentResultSchema: z.ZodType<RestoreDocumentResult> = z.object({
  document: workspaceDocumentListItemSchema,
  restoredIds: z.array(documentIdSchema),
  nestedCount: z.number().int().nonnegative(),
  movedToTopLevel: z.boolean(),
  formerParentTitle: z.string().nullable(),
});

export const trashDocumentItemSchema: z.ZodType<TrashDocumentItem> = z.object({
  document: workspaceDocumentListItemSchema,
  nestedCount: z.number().int().nonnegative(),
  deletedBy: z.string().nullable(),
  deletedByName: z.string().nullable(),
  deletedAt: z.number().int(),
  daysRemaining: z.number().int().nonnegative(),
  canRestore: z.boolean(),
});

export function documentRestoreDeadline(deletedAt: number): number {
  return deletedAt + DOCUMENT_RESTORE_WINDOW_MS;
}

export function documentDaysRemaining(deletedAt: number, now: number): number {
  const remainingMs = documentRestoreDeadline(deletedAt) - now;
  if (remainingMs <= 0) return 0;
  return Math.min(30, Math.max(1, Math.ceil(remainingMs / DAY_MS)));
}

export function canRestoreDocument(input: {
  readonly document: Pick<WorkspaceDocumentListItem, "deletedAt" | "deletedBy">;
  readonly accountId: string | null;
  readonly role: "owner" | "member" | "guest";
  readonly now: number;
}): boolean {
  const { document, accountId, role, now } = input;
  if (document.deletedAt === null) return false;
  if (now >= documentRestoreDeadline(document.deletedAt)) return false;
  if (role === "owner") return true;
  if (role === "member" && accountId !== null && document.deletedBy === accountId) return true;
  return false;
}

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

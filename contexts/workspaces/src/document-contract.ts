import { z } from "zod";

export const DOCUMENTS_COLLECTION = "documents" as const;
export const CREATE_DOCUMENT_MUTATION = "documents.create" as const;

export interface CreateDocumentInput {
  id: string;
  title: string;
  parentId?: string | undefined;
}
// A type alias (not an interface) so list rows fit `Record<string, unknown>` sync collections.
export type WorkspaceDocumentListItem = {
  id: string;
  title: string;
  parentId: string | null;
  createdAt: number;
  updatedAt: number;
};
export interface WorkspaceDocument extends WorkspaceDocumentListItem {
  markdown: string;
}

export const LIST_DOCUMENTS_QUERY = "documents.list" as const;
export const GET_DOCUMENT_QUERY = "documents.get" as const;

export const createDocumentInputSchema: z.ZodType<CreateDocumentInput> = z.object({
  id: z.uuid(),
  title: z.string().trim().min(1).max(256),
  parentId: z.uuid().optional(),
});

const documentListItem = z.object({
  id: z.uuid(),
  title: z.string(),
  parentId: z.uuid().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export const workspaceDocumentListItemSchema: z.ZodType<WorkspaceDocumentListItem> =
  documentListItem;
export const workspaceDocumentSchema: z.ZodType<WorkspaceDocument> = documentListItem.extend({
  markdown: z.string(),
});
export const createDocumentResultSchema: z.ZodType<{ document: WorkspaceDocument }> = z.object({
  document: workspaceDocumentSchema,
});

import { z } from "zod";

export const DOCUMENTS_COLLECTION = "documents" as const;
export const CREATE_DOCUMENT_MUTATION = "documents.create" as const;
export const SET_DOCUMENT_PROJECT_MUTATION = "documents.set_project" as const;

export interface CreateDocumentInput {
  id: string;
  title: string;
  parentId?: string | undefined;
  projectId?: string | undefined;
}

// A type alias (not an interface) so list rows fit `Record<string, unknown>` sync collections.
export type WorkspaceDocumentListItem = {
  id: string;
  title: string;
  parentId: string | null;
  projectId: string | null;
  createdAt: number;
  updatedAt: number;
};

export type WorkspaceDocument = WorkspaceDocumentListItem & {
  markdown: string;
};

export const LIST_DOCUMENTS_QUERY = "documents.list" as const;
export const GET_DOCUMENT_QUERY = "documents.get" as const;

export const createDocumentInputSchema: z.ZodType<CreateDocumentInput> = z.object({
  id: z.uuid(),
  title: z.string().trim().min(1).max(256),
  parentId: z.uuid().optional(),
  projectId: z.uuid().optional(),
});

export interface SetDocumentProjectInput {
  id: string;
  projectId: string | null;
}

export const setDocumentProjectInputSchema: z.ZodType<SetDocumentProjectInput> = z.object({
  id: z.uuid(),
  projectId: z.uuid().nullable(),
});

const documentListItem = z.object({
  id: z.uuid(),
  title: z.string(),
  parentId: z.uuid().nullable(),
  projectId: z.uuid().nullable().default(null),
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

export function createWorkspaceDocument(
  input: CreateDocumentInput,
  now: number,
): WorkspaceDocument {
  return {
    id: input.id,
    title: input.title,
    parentId: input.parentId ?? null,
    projectId: input.projectId ?? null,
    markdown: "",
    createdAt: now,
    updatedAt: now,
  };
}

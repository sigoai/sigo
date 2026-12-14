import { z } from "zod";

import { documentIdSchema, documentShortIdSchema } from "./document-ids.ts";

// Shared Backlinks contract for Documents, Tasks, and Projects mentioning a target Document (ADR-0069, SIGO-799).

export const LIST_DOCUMENT_BACKLINKS_QUERY = "documents.backlinks" as const;

export const documentBacklinkSourceTypeSchema: z.ZodType<"document" | "task" | "project"> = z.enum([
  "document",
  "task",
  "project",
]);

export type DocumentBacklinkSourceType = z.infer<typeof documentBacklinkSourceTypeSchema>;

export interface DocumentBacklinkItem {
  readonly sourceType: DocumentBacklinkSourceType;
  readonly sourceId: string;
  readonly title: string;
  readonly excerpt: string;
  readonly updatedAt: number;
  readonly shortId?: string | undefined;
  readonly icon?: string | null | undefined;
  readonly taskKey?: string | undefined;
  readonly taskNumber?: number | undefined;
  readonly statusName?: string | null | undefined;
  readonly statusCategory?: string | null | undefined;
  readonly statusAnchor?: string | null | undefined;
  readonly projectStatus?: string | null | undefined;
}

export const documentBacklinkItemSchema: z.ZodType<DocumentBacklinkItem> = z.object({
  sourceType: documentBacklinkSourceTypeSchema,
  sourceId: z.string().min(1),
  title: z.string(),
  excerpt: z.string(),
  updatedAt: z.number().int(),
  shortId: documentShortIdSchema.optional(),
  icon: z.string().nullable().optional(),
  taskKey: z.string().min(1).optional(),
  taskNumber: z.number().int().positive().optional(),
  statusName: z.string().nullable().optional(),
  statusCategory: z.string().nullable().optional(),
  statusAnchor: z.string().nullable().optional(),
  projectStatus: z.string().nullable().optional(),
});

export const listDocumentBacklinksInputSchema: z.ZodType<string> = documentIdSchema;

export const listDocumentBacklinksResultSchema: z.ZodType<DocumentBacklinkItem[]> = z.array(
  documentBacklinkItemSchema,
);

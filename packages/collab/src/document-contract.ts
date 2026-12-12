import { z } from "zod";

const MAX_MARKDOWN_BYTES = 512 * 1024;
const MAX_BASE_LENGTH = Math.ceil(MAX_MARKDOWN_BYTES / 3) * 4;
export const DOCUMENT_EDIT_REQUEST_MAX_BYTES: number = 5 * 1024 * 1024;

const baseSchema = z
  .string()
  .max(MAX_BASE_LENGTH + 44)
  .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
const decisionSchema = z.strictObject({
  id: z.number().int().nonnegative(),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  choice: z.enum(["mine", "theirs"]),
});

export interface DocumentEditSnapshot {
  base: string;
  markdown: string;
}
export interface SaveDocumentEditInput extends DocumentEditSnapshot {
  decisions: Array<{ id: number; fingerprint: string; choice: "mine" | "theirs" }>;
}
export interface DocumentBlockConflict {
  id: number;
  fingerprint: string;
  mine: string;
  theirs: string;
}
export type SaveDocumentEditResult =
  | { kind: "saved"; markdown: string }
  | { kind: "conflict"; conflicts: DocumentBlockConflict[] }
  | {
      kind: "error";
      code: "not_found" | "read_only" | "invalid_edit" | "size_limit_exceeded";
      message: string;
    };

export const documentEditSnapshotSchema: z.ZodType<DocumentEditSnapshot> = z.object({
  base: baseSchema,
  markdown: z.string(),
});
export const saveDocumentEditInputSchema: z.ZodType<SaveDocumentEditInput> = z.strictObject({
  base: baseSchema,
  markdown: z
    .string()
    .max(MAX_MARKDOWN_BYTES)
    .refine((value) => new TextEncoder().encode(value).byteLength <= MAX_MARKDOWN_BYTES),
  decisions: z.array(decisionSchema).max(4096),
});

export const saveDocumentEditResultSchema: z.ZodType<SaveDocumentEditResult> = z.discriminatedUnion(
  "kind",
  [
    z.object({ kind: z.literal("saved"), markdown: z.string() }),
    z.object({
      kind: z.literal("conflict"),
      conflicts: z
        .array(
          z.object({
            id: z.number().int().nonnegative(),
            fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
            mine: z.string(),
            theirs: z.string(),
          }),
        )
        .min(1),
    }),
    z.object({
      kind: z.literal("error"),
      code: z.enum(["not_found", "read_only", "invalid_edit", "size_limit_exceeded"]),
      message: z.string(),
    }),
  ],
);

export function documentEditPath(workspaceId: string, documentId: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/rooms/${encodeURIComponent(`document-body:${documentId}`)}/document`;
}

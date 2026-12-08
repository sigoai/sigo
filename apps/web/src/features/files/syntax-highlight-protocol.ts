import { SYNTAX_TOKEN_ROLES } from "@sigo/code-view/theme";
import { z } from "zod";

const syntaxTokenRoleSchema = z.enum(SYNTAX_TOKEN_ROLES);

export const syntaxTokenSchema = z.object({
  text: z.string(),
  role: syntaxTokenRoleSchema,
  italic: z.boolean().optional(),
  bold: z.boolean().optional(),
  underline: z.boolean().optional(),
});

export const syntaxHighlightRequestSchema = z.object({
  id: z.number().int().nonnegative(),
  code: z.string(),
  pathOrLang: z.string(),
});

export type SyntaxHighlightRequest = z.infer<typeof syntaxHighlightRequestSchema>;

const highlightDegradeReasonSchema = z.enum([
  "no-engine",
  "engine-error",
  "unsupported-language",
  "grammar-error",
]);

export const syntaxHighlightResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    id: z.number().int().nonnegative(),
    ok: z.literal(true),
    lines: z.array(z.array(syntaxTokenSchema)),
    language: z.string().nullable(),
    degraded: z.boolean(),
    reason: highlightDegradeReasonSchema.optional(),
  }),
  z.object({
    id: z.number().int().nonnegative(),
    ok: z.literal(false),
    error: z.string(),
  }),
]);

export type SyntaxHighlightResponse = z.infer<typeof syntaxHighlightResponseSchema>;

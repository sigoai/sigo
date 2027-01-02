import { z } from "zod";

import { documentIdSchema, documentShortIdSchema } from "./document-ids.ts";

// The last part of a Document address (`/<address>/documents/<slug>-<shortId>`, ADR-0136).
// Resolved by trailing 12-hex-digit `shortId` so renames never break existing links.

export type DocumentLinkLookup = { readonly by: "id" | "shortId"; readonly value: string };

export const documentLinkLookupSchema: z.ZodType<DocumentLinkLookup> = z.discriminatedUnion("by", [
  z.object({ by: z.literal("id"), value: documentIdSchema }),
  z.object({ by: z.literal("shortId"), value: documentShortIdSchema }),
]);

export function parseDocumentLinkReference(reference: string): DocumentLinkLookup | undefined {
  const normalized = reference.trim().toLowerCase();
  if (!normalized) return undefined;
  if (documentIdSchema.safeParse(normalized).success) {
    return { by: "id", value: normalized };
  }
  const shortId = normalized.split("-").at(-1);
  if (shortId !== undefined && documentShortIdSchema.safeParse(shortId).success) {
    return { by: "shortId", value: shortId };
  }
  return undefined;
}

export function documentLinkReference(document: {
  readonly title: string;
  readonly shortId: string;
}): string {
  const slug = document.title
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const reference = `${slug || "document"}-${document.shortId.toLowerCase()}`;
  return documentIdSchema.safeParse(reference).success ? `document-${reference}` : reference;
}

export function findLinkedDocument<T extends { readonly id: string; readonly shortId: string }>(
  documents: readonly T[],
  reference: string,
): T | undefined {
  const lookup = parseDocumentLinkReference(reference);
  if (!lookup) return undefined;
  return documents.find((document) => document[lookup.by].toLowerCase() === lookup.value);
}

import { describe, expect, it } from "vitest";

import { createDocumentId, documentShortIdFromId } from "./document-ids.ts";
import {
  documentLinkReference,
  findLinkedDocument,
  parseDocumentLinkReference,
} from "./document-links.ts";

describe("Document link references (ADR-0069)", () => {
  it("formats slug-shortId links and resolves them regardless of slug renames", () => {
    const id = createDocumentId(1_765_700_000_000);
    const shortId = documentShortIdFromId(id);
    const doc = { id, shortId, title: "Checkout runbook" };

    const ref = documentLinkReference(doc);
    expect(ref).toBe(`checkout-runbook-${shortId}`);
    expect(parseDocumentLinkReference(ref)).toEqual({ by: "shortId", value: shortId });
    expect(parseDocumentLinkReference(`old-retired-slug-${shortId}`)).toEqual({
      by: "shortId",
      value: shortId,
    });
    expect(parseDocumentLinkReference(id)).toEqual({ by: "id", value: id });

    expect(findLinkedDocument([doc], `old-retired-slug-${shortId}`)).toEqual(doc);
    expect(findLinkedDocument([doc], id)).toEqual(doc);
  });

  it("falls back to document-<shortId> for non-ASCII or empty titles and avoids UUID collisions", () => {
    const shortId = "abcdef012345";
    expect(documentLinkReference({ title: "部署手册", shortId })).toBe(`document-${shortId}`);
    expect(documentLinkReference({ title: "", shortId })).toBe(`document-${shortId}`);
    expect(documentLinkReference({ title: "12345678-1234-4234-8234", shortId })).toBe(
      `document-12345678-1234-4234-8234-${shortId}`,
    );
  });
});

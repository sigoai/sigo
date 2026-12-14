import { describe, expect, it } from "vitest";

import {
  createDocumentId,
  documentIdSchema,
  documentShortIdFromId,
  documentShortIdSchema,
  generateSortKeyBetween,
  generateTrailingSortKey,
} from "./document-ids.ts";

describe("Document IDs and jittered fractional sort keys (ADR-0069)", () => {
  it("generates RFC 9562 UUIDv7 IDs with unique trailing 12-hex shortIds within the same millisecond", () => {
    const fixedNow = 1_765_700_000_000;
    const ids = Array.from({ length: 64 }, () => createDocumentId(fixedNow));
    const shortIds = new Set<string>();

    for (const id of ids) {
      expect(documentIdSchema.safeParse(id).success).toBe(true);
      // RFC 9562 version 7 and variant bits (`8`, `9`, `a`, `b`).
      expect(id[14]).toBe("7");
      expect(["8", "9", "a", "b"]).toContain(id[19]);
      const shortId = documentShortIdFromId(id);
      expect(documentShortIdSchema.safeParse(shortId).success).toBe(true);
      expect(id.endsWith(shortId)).toBe(true);
      shortIds.add(shortId);
    }
    expect(shortIds.size).toBe(64);
  });

  it("orders trailing and in-between fractional sort keys strictly in lexicographical order", () => {
    const keys: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      keys.push(generateTrailingSortKey(keys.at(-1)));
    }
    for (let i = 1; i < keys.length; i += 1) {
      const prev = keys[i - 1];
      const curr = keys[i];
      expect(prev && curr ? prev < curr : false).toBe(true);
    }

    // Repeatedly bisect between two adjacent keys.
    let left = keys[0] ?? "";
    const right = keys[1] ?? "";
    for (let i = 0; i < 25; i += 1) {
      const mid = generateSortKeyBetween(left, right);
      expect(left < mid).toBe(true);
      expect(mid < right).toBe(true);
      left = mid;
    }

    // Prepend before the earliest key.
    let earliest = keys[0] ?? "";
    for (let i = 0; i < 10; i += 1) {
      const before = generateSortKeyBetween(null, earliest);
      expect(before < earliest).toBe(true);
      earliest = before;
    }
  });
});

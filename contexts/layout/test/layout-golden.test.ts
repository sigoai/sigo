import { committedVectors, readVectors } from "@sigo/golden-vectors/io";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  applyEdit,
  CREATES,
  EDITS,
  LAYOUT_VECTORS,
  layoutVectors,
} from "./golden/layout-vectors.ts";

const fileSchema = z.object({
  documentVersion: z.number().int(),
  before: z.unknown(),
  cases: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      version: z.number().int(),
      intent: z.record(z.string(), z.unknown()),
      outcome: z.record(z.string(), z.unknown()),
      after: z.unknown(),
    }),
  ),
});

function vectors() {
  return fileSchema.parse(readVectors(LAYOUT_VECTORS));
}

describe("layout intent golden vectors", () => {
  test("the committed file matches the generator, including key order", async () => {
    const generated = await layoutVectors();
    const committed = committedVectors(LAYOUT_VECTORS, generated);
    expect(JSON.stringify(committed)).toBe(JSON.stringify(generated));
  });

  test("every intent kind is covered", () => {
    const kinds = new Set(vectors().cases.map(({ intent }) => intent.kind));
    expect([...kinds].sort((a, b) => String(a).localeCompare(String(b)))).toEqual(
      [
        "close-pane",
        "close-tab",
        "create-terminal",
        "move-pane",
        "move-tab",
        "open-file-pane",
        "rename",
        "reorder-spaces",
        "resize-split",
        "split-pane",
      ].sort((a, b) => a.localeCompare(b)),
    );
  });

  test.each([...EDITS, ...CREATES].map(({ name }) => name))("replays %s", async (name) => {
    const file = vectors();
    const vector = file.cases.find((item) => item.name === name);
    expect(vector).toBeDefined();
    if (!vector) return;
    const { outcome, after } = await applyEdit(file.before, vector);
    expect(outcome).toEqual(vector.outcome);
    // Order-sensitive: unknown fields must keep their place in the written document.
    expect(JSON.stringify(after)).toBe(JSON.stringify(vector.after));
  });
});

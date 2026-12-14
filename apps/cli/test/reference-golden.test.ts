import { committedVectors, readVectors } from "@sigo/golden-vectors/io";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import { parseReference, referenceKinds } from "../src/reference-grammar.ts";
import { referenceSelector, resolveReference } from "../src/reference.ts";
import { plain, REFERENCE_VECTORS, referenceVectors } from "./golden/reference-vectors.ts";

const named = { id: z.string(), name: z.string().nullable().exactOptional() };
const catalogSchema = z.array(
  z.object({
    ...named,
    targets: z.array(
      z.object({
        ...named,
        default: z.boolean().exactOptional(),
        socketPath: z.string().exactOptional(),
        spaces: z.array(
          z.object({
            ...named,
            checkoutDirectory: z.string().exactOptional(),
            tabs: z.array(
              z.object({
                ...named,
                panes: z.array(z.object({ ...named, terminalAddress: z.string().exactOptional() })),
              }),
            ),
          }),
        ),
      }),
    ),
  }),
);
const kind = z.enum(["computer", "target", "space", "tab", "pane"]);
const locationSchema = z.object({
  computerId: z.string(),
  targetId: z.string().exactOptional(),
  spaceId: z.string().exactOptional(),
  tabId: z.string().exactOptional(),
  paneId: z.string().exactOptional(),
});
const fileSchema = z.object({
  parse: z.array(z.object({ selector: z.string(), results: z.record(kind, z.unknown()) })),
  format: z.array(z.object({ location: locationSchema, selector: z.string() })),
  catalog: catalogSchema,
  resolve: z.array(
    z.object({
      name: z.string(),
      kind,
      selector: z.string(),
      context: z
        .object({
          pane: z.object({ socketPath: z.string(), terminalAddress: z.string() }).optional(),
          checkoutDirectory: z.string().optional(),
        })
        .optional(),
      result: z.object({ kind: z.string() }).loose(),
    }),
  ),
});

function vectors() {
  return fileSchema.parse(readVectors(REFERENCE_VECTORS));
}

describe("terminal reference golden vectors", () => {
  test("the committed file matches the generator", () => {
    const generated = plain(referenceVectors());
    expect(committedVectors(REFERENCE_VECTORS, generated)).toEqual(generated);
  });

  test("selectors parse into parts for every expected kind", () => {
    for (const { selector, results } of vectors().parse)
      for (const expected of referenceKinds)
        expect({ selector, expected, parts: plain(parseReference(selector, expected)) }).toEqual({
          selector,
          expected,
          parts: results[expected],
        });
  });

  test("locations format into percent-encoded selectors that parse back", () => {
    for (const { location, selector } of vectors().format) {
      expect(referenceSelector(location)).toBe(selector);
      const deepest = location.paneId
        ? "pane"
        : location.tabId
          ? "tab"
          : location.spaceId
            ? "space"
            : location.targetId
              ? "target"
              : "computer";
      const parts = parseReference(selector, deepest);
      expect(parts?.computer).toBe(location.computerId);
    }
  });

  test("selectors resolve against the catalog, including ambiguity", () => {
    const { catalog, resolve } = vectors();
    expect(new Set(resolve.map(({ result }) => result.kind))).toEqual(
      new Set(["resolved", "invalid", "missing", "ambiguous", "unmatched"]),
    );
    for (const { name, kind: expected, selector, context, result } of resolve) {
      const actual = resolveReference({
        catalog,
        kind: expected,
        selector,
        ...(context && {
          context: {
            ...(context.pane && { pane: context.pane }),
            ...(context.checkoutDirectory && { checkoutDirectory: context.checkoutDirectory }),
          },
        }),
      });
      expect({ name, result: plain(actual) }).toEqual({ name, result });
    }
  });
});

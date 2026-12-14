import { committedVectors, readVectors } from "@sigo/golden-vectors/io";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  AGENT_STATES,
  arrangeInbox,
  compareInboxEntries,
  inboxEntrySchema,
  inboxGroupOf,
  INBOX_GROUPS,
  nextAttention,
  partitionSnoozed,
} from "../src/contract.ts";
import { compactSections, INBOX_VECTORS, inboxVectors, label } from "./golden/inbox-vectors.ts";

const entries = z.array(inboxEntrySchema);
const fileSchema = z.object({
  groups: z.array(
    z.object({
      state: z.enum(AGENT_STATES).nullable(),
      turn: z.number().int(),
      seen: z.number().int().nullable(),
      group: z.enum(INBOX_GROUPS),
    }),
  ),
  sort: z.object({ entries, order: z.array(z.string()) }),
  localeTieBreak: z.object({ entries, order: z.array(z.string()) }),
  arrangements: z.array(z.object({ name: z.string(), entries, sections: z.array(z.unknown()) })),
  nextAttention: z.object({
    arrangement: z.string(),
    steps: z.array(z.object({ current: z.string().nullable(), next: z.string().nullable() })),
  }),
  snoozed: z.object({ entries, remaining: z.array(z.string()), snoozed: z.array(z.string()) }),
});

function vectors() {
  return fileSchema.parse(readVectors(INBOX_VECTORS));
}

describe("inbox golden vectors", () => {
  test("the committed file matches the generator", () => {
    const generated = inboxVectors();
    expect(committedVectors(INBOX_VECTORS, generated)).toEqual(generated);
  });

  test("states map to groups", () => {
    for (const { state, turn, seen, group } of vectors().groups)
      expect({ state, turn, seen, group: inboxGroupOf(state, turn, seen) }).toEqual({
        state,
        turn,
        seen,
        group,
      });
  });

  test("entries sort by group, recency, creation, then reference", () => {
    const { sort, localeTieBreak } = vectors();
    for (const { entries: input, order } of [sort, localeTieBreak])
      expect([...input].sort(compareInboxEntries).map(label)).toEqual(order);
  });

  test("arrangements group rows and nest helpers", () => {
    for (const { name, entries: input, sections } of vectors().arrangements)
      expect({ name, sections: compactSections(arrangeInbox(input)) }).toEqual({ name, sections });
  });

  test("Needs you stepping follows display order and wraps", () => {
    const file = vectors();
    const arrangement = file.arrangements.find(
      ({ name }) => name === file.nextAttention.arrangement,
    );
    const sections = arrangeInbox(arrangement?.entries ?? []);
    for (const { current, next } of file.nextAttention.steps) {
      const entry = arrangement?.entries.find((item) => label(item) === current);
      const result = nextAttention(sections, entry?.reference);
      expect({ current, next: result ? label(result) : null }).toEqual({ current, next });
    }
  });

  test("snoozed entries move to the collapsed row in sort order", () => {
    const { snoozed } = vectors();
    const partition = partitionSnoozed(snoozed.entries);
    expect(partition.entries.map(label)).toEqual(snoozed.remaining);
    expect(partition.snoozed.map(label)).toEqual(snoozed.snoozed);
  });
});

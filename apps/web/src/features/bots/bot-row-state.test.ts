import { readVectors } from "@sigo/golden-vectors/io";
import { expect, test } from "vitest";
import { z } from "zod";

import { botRowState } from "./bot-row-state.ts";

const table = z
  .object({
    bots: z.array(
      z.object({
        name: z.string(),
        status: z.enum(["active", "paused", "quota_exhausted"]),
        runtime: z.enum(["local", "cloud"]),
        online: z.boolean(),
        asks: z.array(z.object({ text: z.string(), since: z.number() })),
        work: z.object({ title: z.string(), since: z.number() }).nullable(),
        line: z.string(),
        state: z.enum(["needs", "working"]).nullable(),
        since: z.number().nullable(),
        quiet: z.boolean(),
      }),
    ),
  })
  .parse(readVectors("inbox/bot-lines.json"));

const STATUS = { needs: "attention", working: "active" } as const;

test.each(table.bots)(
  "$name",
  ({ status, runtime, online, asks, work, line, state, since, quiet }) => {
    const presence = { computerName: "Studio", offline: !online, quotaExhausted: false };
    const shown = botRowState({
      bot: { status, runtime },
      presence,
      asks,
      ...(work && { work }),
    });
    expect({ ...shown, status: shown.status, since: shown.since }).toEqual({
      line,
      status: state ? STATUS[state] : undefined,
      since: since ?? undefined,
      quiet,
    });
  },
);

test("the usage of the account says that the time is used up before the computer does", () => {
  const presence = { computerName: "Cloud computer", offline: true, quotaExhausted: true };
  const shown = botRowState({
    bot: { status: "active", runtime: "cloud" },
    presence,
    asks: [],
  });
  expect(shown).toEqual({ line: "Paused, cloud time used up today", quiet: true });
});

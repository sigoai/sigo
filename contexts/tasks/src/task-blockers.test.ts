import { readFileSync } from "node:fs";

import { expect, it } from "vitest";
import { z } from "zod";

import {
  formatWaitingOn,
  selectOpenBlockers,
  taskDeliverySummarySchema,
  taskRelationSchema,
  taskStatusRowSchema,
} from "./contract.ts";

const fixture = z
  .object({
    statusSets: z.record(z.string(), z.array(taskStatusRowSchema)),
    cases: z.array(
      z.object({
        name: z.string(),
        statuses: z.string(),
        tasks: z.array(
          z.object({
            id: z.string(),
            parentTaskId: z.string().nullable(),
            statusId: z.string(),
            delivery: taskDeliverySummarySchema.optional(),
            deletedAt: z.number().nullable(),
          }),
        ),
        relations: z.array(taskRelationSchema),
        waiting: z.record(z.string(), z.array(z.string())),
      }),
    ),
  })
  .parse(
    JSON.parse(readFileSync(new URL("../fixtures/open-blockers.json", import.meta.url), "utf8")),
  );

it.each(fixture.cases)("$name", ({ statuses, tasks, relations, waiting }) => {
  const open = selectOpenBlockers(tasks, fixture.statusSets[statuses] ?? [], relations);
  expect(
    Object.fromEntries([...open].map(([id, rows]) => [id, rows.map((row) => row.id)])),
  ).toEqual(waiting);
});

it("names up to two Tasks, then counts them", () => {
  expect(formatWaitingOn(["PAY-39"])).toBe("Waiting on PAY-39");
  expect(formatWaitingOn(["PAY-39", "PAY-44"])).toBe("Waiting on PAY-39 and PAY-44");
  expect(formatWaitingOn(["PAY-39", "PAY-44", "PAY-45"])).toBe("Waiting on 3 Tasks");
});

import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { runSigoCapture } from "./host-daemon-fixture.ts";
import { workTest } from "./workspace-work-fixture.ts";

test.use({ trace: "off", screenshot: "off", video: "off" });

const listSchema = z.object({
  type: z.literal("task_list"),
  tasks: z.array(z.object({ title: z.string() })),
  descriptionCount: z.number().nullable(),
  cache: z.object({ syncedAt: z.number() }).nullable(),
});

// The fixture has "Reconcile payments" and "Check receipts", both described as "Check every invoice".
workTest(
  "a search leaves descriptions out, counts them, and adds them when asked",
  async (work) => {
    const { env, cli, service, first, second, mutate } = work;
    const created = cli("task", "create", "Invoice 图片 export", "--parent", "PAY-1", "--json");
    expect(created.code, created.output).toBe(0);
    const labelled = cli("task", "create", "Refund", "--description", "", "--json");
    expect(labelled.code, labelled.output).toBe(0);
    const { id: refund } = z
      .object({ task: z.object({ id: z.string() }) })
      .parse(JSON.parse(labelled.stdout)).task;
    await mutate("taskLabels.create", { id: randomUUID(), name: "Invoice", taskId: refund });
    for (const id of [second, refund])
      await mutate("tasks.update", { id, statusId: "status_backlog" });

    // The replica of the Host daemon, and the Service alone for a computer without one.
    const alone = { ...env, SIGO_STATE_DIR: join(env.HOME, "no-daemon") };
    const ways = [
      ["Host daemon", env],
      ["Service", alone],
    ] as const;
    for (const [way, from] of ways) {
      await test.step(way, async () => {
        const text = (...args: string[]) => runSigoCapture(from, ["task", "list", ...args]);
        const list = (...args: string[]) => {
          const result = text(...args, "--json");
          expect(result.code, result.output).toBe(0);
          expect(result.stdout.trimEnd().split("\n"), way).toHaveLength(1);
          const { tasks, descriptionCount, cache } = listSchema.parse(JSON.parse(result.stdout));
          expect(cache === null, way).toBe(from === alone);
          return [tasks.map(({ title }) => title).toSorted(), descriptionCount];
        };
        const listed = ["Invoice 图片 export", "Refund"];
        const described = ["Check receipts", "Reconcile payments"];

        await expect.poll(() => list("--search", "INVOICE"), { message: way }).toEqual([listed, 2]);
        expect(list("--search", "invoice", "--descriptions")).toEqual([
          [...described, ...listed].toSorted(),
          2,
        ]);
        expect(list("--search", "图片 invoice")).toEqual([[listed[0]], 0]);
        expect(list()[1]).toBeNull();

        // The other filters hold for the results and for the number.
        expect(list("--search", "invoice", "--label", "Invoice")).toEqual([["Refund"], 0]);
        expect(list("--search", "invoice", "--parent", "PAY-1")).toEqual([[listed[0]], 0]);
        expect(list("--search", "invoice", "--assignee", "none")).toEqual([listed, 1]);
        expect(list("--search", "invoice", "--status", "Backlog")).toEqual([["Refund"], 1]);
        expect(list("--search", "invoice", "--ready")).toEqual([[listed[0]], 1]);

        const more = "more in descriptions. Add --descriptions to list them.";
        expect(text("--search", "invoice").stdout.trimEnd().split("\n").at(-1)).toBe(`2 ${more}`);
        const onlyDescribed = text("--search", "every").stdout;
        expect(onlyDescribed).toContain("No Tasks.");
        expect(onlyDescribed.trimEnd().split("\n").at(-1)).toBe(`2 ${more}`);
        for (const args of [
          ["--search", "invoice", "--descriptions"],
          ["--search", "absent"],
          [],
        ]) {
          expect(text(...args).stdout).not.toContain("in descriptions");
        }

        for (const args of [["--descriptions"], ["--descriptions", "--search", " "]]) {
          const refused = text(...args, "--json");
          expect(refused.code).toBe(2);
          expect(JSON.parse(refused.stdout)).toMatchObject({
            error: {
              code: "usage",
              message: "--descriptions needs a search. Add --search with the words to find.",
              next: "sigo task list --search <text> --descriptions",
            },
          });
        }
      });
    }

    // The number follows a change that has not reached the Service.
    await service.restart(async () => {
      const edited = cli("task", "edit", first, "--description", "Done", "--no-wait");
      expect(edited.code, edited.output).toBe(0);
      const offline = cli("task", "list", "--search", "invoice", "--json");
      expect(listSchema.parse(JSON.parse(offline.stdout)).descriptionCount).toBe(1);
    });
  },
);

test("help and completion name the search options", () => {
  const help = runSigoCapture(process.env, ["task", "list", "--help"]).stdout;
  expect(help).toContain("--search <TEXT>");
  expect(help).toContain("--descriptions");
  const complete = (...words: string[]) =>
    runSigoCapture(process.env, ["__complete", "bash", "task", ...words]).stdout;
  expect(complete("list", "--s")).toBe("--search\n");
  expect(complete("list", "--d")).toBe("");
  expect(complete("list", "--search", "invoice", "--d")).toBe("--descriptions\n");
  expect(complete("list", "--search=invoice", "--descriptions", "--")).toBe("--assignee\n");
  expect(complete("list", "--search", "--d")).toBe("");
  expect(complete("edit", "--s")).toBe("");
});

import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { compiledSigo } from "./host-daemon-fixture.ts";
import { printedCommand, workTest } from "./workspace-work-fixture.ts";

test.use({ trace: "off", screenshot: "off", video: "off" });

const taskSchema = z.object({
  id: z.string(),
  identifier: z.string().nullable(),
  title: z.string(),
  waitingOn: z.array(z.object({ identifier: z.string().nullable() })),
});
const nextSchema = z.object({
  ready: z.array(taskSchema),
  waiting: z.array(taskSchema),
  working: z.array(taskSchema),
  other: z.array(taskSchema),
  cache: z.object({ current: z.boolean() }),
});
const maybeOld = "The Service did not answer, so the Tasks on this computer may be out of date.";

workTest("relations made offline count at once and reach the Service", async (work) => {
  const { cli, service, env, task, second } = work;
  const json = (...args: string[]) => {
    const result = cli(...args, "--json");
    expect(result.code, result.output).toBe(0);
    return JSON.parse(result.stdout);
  };
  const file = join(env.HOME, "import.json");
  writeFileSync(
    file,
    JSON.stringify({
      parent: { key: "import", title: "Import invoices", priority: "high" },
      subTasks: [
        { key: "write", title: "Write rows", blockedBy: ["read", "PAY-1"] },
        { key: "read", title: "Read files", status: "Todo" },
        { key: "docs", title: "Describe it", blockedBy: ["write"], relatedTo: ["PAY-2"] },
      ],
    }),
  );
  expect(json("task", "view", "PAY-2").cache.current).toBe(true);

  let batch: { key: string; id: string }[] = [];
  await service.restart(async () => {
    json("task", "edit", "PAY-2", "--blocked-by", "PAY-1", "--no-wait");
    const queued = json("task", "create", "Refund", "--blocked-by", "PAY-2", "--no-wait");
    expect(queued).toMatchObject({ operation: "create", queued: true });
    batch = json("task", "create", "--from", file, "--no-wait").tasks;
    expect(batch.map(({ key }) => key)).toEqual(["import", "write", "read", "docs"]);

    const view = json("task", "view", "PAY-2");
    expect(view.task.waitingOn).toMatchObject([{ identifier: "PAY-1" }]);
    expect(view.task.relations).toMatchObject([
      { side: "blocked_by", identifier: "PAY-1", holds: true },
      { side: "blocking", title: "Refund", holds: false },
      { side: "related_to", title: "Describe it", holds: false },
    ]);
    expect(view.cache.current).toBe(false);
    const text = cli("task", "view", "PAY-2").stdout;
    expect(text).toContain("Blocked by: PAY-1  Reconcile payments");
    expect(text).toContain("Waiting on PAY-1");
    expect(text).toContain("it may be out of date.");

    // A command that decides does not decide from old data.
    for (const args of [
      ["task", "next", batch[0]?.id ?? ""],
      ["task", "list", "--ready"],
    ]) {
      const refused = cli(...args, "--json");
      expect(refused.code, refused.output).toBe(1);
      expect(JSON.parse(refused.stdout)).toMatchObject({
        error: {
          code: "failed",
          message: maybeOld,
          next: expect.stringContaining("Check the connection to the Service"),
        },
      });
    }
  });

  await expect
    .poll(() => json("task", "view", batch[3]?.id ?? "").task.identifier, { timeout: 30_000 })
    .toMatch(/^PAY-\d+$/);
  const next = nextSchema.parse(json("task", "next", batch[0]?.id ?? ""));
  expect(next.ready.map(({ title }) => title)).toEqual(["Read files"]);
  const read = next.ready[0]?.identifier;
  expect(next.waiting.map(({ title, waitingOn }) => [title, waitingOn.length])).toEqual([
    ["Write rows", 2],
    ["Describe it", 1],
  ]);
  expect(next.waiting[0]?.waitingOn.map(({ identifier }) => identifier)).toEqual(
    expect.arrayContaining(["PAY-1", read]),
  );
  expect(next.cache.current).toBe(true);
  const text = cli("task", "next", batch[0]?.id ?? "").stdout;
  expect(text).toMatch(/Ready\nPAY-\d+ {2}Read files {2}High\n/);
  expect(text).toContain(`sigo task start ${read}`);

  const ready: { title: string }[] = json("task", "list", "--ready").tasks;
  expect(ready.map(({ title }) => title).toSorted()).toEqual([
    "Import invoices",
    "Read files",
    "Reconcile payments",
  ]);
  // The Service applies the same rule to the relations it now has.
  await expect(work.mutate("tasks.startWork", { taskId: second })).rejects.toThrow();
  expect((await task(second)).work).toBeUndefined();

  json("task", "edit", "PAY-2", "--remove-blocked-by", "PAY-1");
  expect(json("task", "view", "PAY-2").task.waitingOn).toEqual([]);
  const circle = cli("task", "edit", "PAY-2", "--blocked-by", read ?? "", "--json");
  expect(circle.code, circle.output).toBe(0);
  const closing = cli("task", "edit", read ?? "", "--blocked-by", "PAY-2", "--json");
  expect(closing.code).toBe(2);
  expect(JSON.parse(closing.stdout).error.message).toContain("PAY-2");

  // One edit changes a relation and a field, and each open Sub-task is in one group.
  const write = next.waiting[0]?.identifier ?? "";
  json("task", "edit", batch[3]?.id ?? "", "--remove-blocked-by", write, "--status", "Backlog");
  const started = work.outside(env.HOME)(`${compiledSigo()} task start ${read} --via Codex`);
  expect(started.code, started.text).toBe(0);
  const groups = () => {
    const now = nextSchema.parse(json("task", "next", batch[0]?.id ?? ""));
    return [now.ready, now.waiting, now.working, now.other].map((group) =>
      group.map(({ title }) => title),
    );
  };
  await expect.poll(groups).toEqual([[], ["Write rows"], ["Read files"], ["Describe it"]]);
});

workTest("a blocked Task is not started and not taken from the agent that has it", async (work) => {
  const { cli, env, task, events, first, second, outside, mutate } = work;
  const shell = outside(env.HOME);
  const sigo = compiledSigo();
  const codex = { CODEX_THREAD_ID: "0199" };
  const claude = { CLAUDECODE: "1" };
  const waiting = "This Task is waiting on PAY-1.";

  const started = shell(`${sigo} task start PAY-2`, codex);
  expect(started.code, started.text).toBe(0);
  await expect.poll(() => task(second)).toMatchObject({ work: { agentName: "Codex" } });
  const before = (await task(second)).work;

  // Somebody finds out that the order is another one while the agent works.
  const reason = "The receipts come from the payments";
  const edited = shell(`${sigo} task edit PAY-2 --blocked-by PAY-1 --reason '${reason}'`, claude);
  expect(edited.code, edited.text).toBe(0);
  expect(await events(second)).toEqual(
    expect.arrayContaining([expect.objectContaining({ via: "Claude Code", reason })]),
  );

  const refused = shell(`${sigo} task start PAY-2 --take-over`, claude);
  expect(refused.code).toBe(1);
  expect(refused.text).toContain(waiting);
  expect((await task(second)).work).toEqual(before);
  const reported = shell(printedCommand(started.text, "--done"));
  expect(reported.code, reported.text).toBe(0);
  await expect.poll(async () => (await task(second)).work).toBeUndefined();
  const outcomes = (await events(second)).filter((event) => event.kind.startsWith("work_"));
  expect(outcomes).toMatchObject([
    { kind: "work_started" },
    { kind: "work_ended", payload: { outcome: "completed" } },
  ]);

  const again = shell(`${sigo} task start PAY-2`, claude);
  expect(again.code).toBe(1);
  expect(again.text).toContain(waiting);
  expect(again.text).not.toContain("Check every invoice");
  expect(cli("task", "list").stdout).toMatch(/PAY-2 .*Waiting on PAY-1/);
  await mutate("tasks.update", { id: first, statusId: "status_accepted" });
  const free = shell(`${sigo} task start PAY-2`, claude);
  expect(free.code, free.text).toBe(0);
});

workTest("an agent signs what it writes, and a person does not", async (work) => {
  const { env, events, first, outside } = work;
  const shell = outside(env.HOME);
  const sigo = compiledSigo();
  const edit = (more: string, names = {}) => shell(`${sigo} task edit PAY-1 ${more}`, names);
  expect(edit("--title Person").code).toBe(0);
  expect(edit("--title Agent", { CODEX_THREAD_ID: "0199" }).code).toBe(0);
  expect(edit("--title Named --via 'My agent' --reason Clearer").code).toBe(0);
  const both = edit("--title Both", { CODEX_THREAD_ID: "0199", CLAUDECODE: "1" });
  expect(both.code).toBe(2);
  expect(both.text).toContain("--via");
  const unsigned = edit("--title Unsigned --reason Clearer");
  expect(unsigned.code).toBe(2);
  expect(unsigned.text).toContain("Add --via");
  const titles = (await events(first)).filter(({ kind }) => kind === "title_changed");
  expect(titles.map(({ via, reason }) => [via, reason])).toEqual([
    [undefined, undefined],
    ["Codex", undefined],
    ["My agent", "Clearer"],
  ]);
});

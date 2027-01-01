import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { coreRpc } from "./core-fixture.ts";
import { compiledSigo, runSigoCapture } from "./host-daemon-fixture.ts";
import { agent, printedCommand, workTest } from "./workspace-work-fixture.ts";

test.use({ trace: "off", screenshot: "off", video: "off" });

workTest(
  "a linked agent starts, resumes and reports Workspace work across a Service outage",
  async (fixture) => {
    const {
      cli,
      call,
      start,
      report,
      create,
      task,
      events,
      first,
      second,
      member,
      owner,
      service,
    } = fixture;
    const refusal = (
      result: { code: number | null; text: string },
      message: string,
      next: string,
    ) => {
      expect(result.code, result.text).toBe(1);
      expect(JSON.parse(result.text)).toEqual({
        schemaVersion: 1,
        type: "error",
        error: { code: "failed", message, next },
      });
    };
    const shell = cli("task", "start", "PAY-1", "--json");
    refusal(
      { code: shell.code, text: shell.stdout },
      "This shell names no agent.",
      "If you are an agent, run the same command again with --via and your name, such as --via Codex. If you are a person, ask your agent to run it.",
    );
    const reject = async (number: string, message: string, next: string) =>
      refusal(await call("task", "start", number, "--json"), message, next);
    create("Closed", "--status", "Done");
    await reject("PAY-3", "This Task is closed.", "Reopen the Task before starting work.");
    create("Canceled", "--status", "Canceled");
    await reject("PAY-4", "This Task is canceled.", "Reopen the Task before starting work.");
    create("Assigned", "--assignee", member.accountId);
    await reject("PAY-5", "This Task is assigned to Ada.", "Ask Ada to reassign the Task first.");
    await reject(
      "GUE-1",
      "Guests can only view this Workspace.",
      "Ask a Workspace Owner to make you a Member.",
    );
    const unknown = await agent(
      join(fixture.env.HOME, "unknown"),
      fixture.core.socketPath,
      fixture.env,
      false,
    );
    // Sigo cannot read its conversation, so it works as one outside of a terminal, under the name seen.
    const unreadable = create("Unreadable");
    expect((await unknown.call("task", "start", "PAY-6")).code).toBe(0);
    await expect.poll(() => task(unreadable)).toMatchObject({ work: { agentName: "Codex" } });
    const old = await start("PAY-1", "Reconcile payments");
    await expect
      .poll(() => task(first))
      .toMatchObject({
        assignee: { kind: "member", accountId: owner.accountId },
        statusId: "status_in_progress",
        work: { agentName: "Codex" },
      });
    const work = (await task(first)).work;
    await expect
      .poll(() => cli("task", "view", "PAY-1").stdout)
      .toContain(`Codex on ${work?.environmentName}`);
    expect(cli("task", "edit", "PAY-1", "--title", "Edited").code).toBe(0);
    const fresh = await start("PAY-1", "Reconcile payments");
    expect(fresh).not.toBe(old);
    const other = await agent(
      join(fixture.env.HOME, "other"),
      fixture.core.socketPath,
      fixture.env,
    );
    refusal(
      await other.call("task", "start", "PAY-1", "--json"),
      "This Task is already being worked on this computer.",
      `If that agent still works, leave the Task to it. If it is gone, or you are that agent and lost your report command, run this. It ends that work, and its report does not count any more: ${compiledSigo()} task start PAY-1 --take-over`,
    );
    expect((await report(old, "--done")).code).not.toBe(0);
    const busy = await call("task", "start", "PAY-2");
    expect(busy.code).not.toBe(0);
    expect(busy.text).toBe(
      "This terminal already has unfinished work. Report the current Task first.\nNext: Use its sigo attempt report command, then start this Task.\n",
    );
    const selector = await call("task", "start", "PAY-2", "--terminal", "t1");
    expect(selector.code).toBe(2);
    expect(selector.text).toContain("--terminal");
    expect((await report(fresh, "--done")).code).toBe(0);
    expect((await report(fresh, "--done")).code).not.toBe(0);
    await expect.poll(() => task(first)).toMatchObject({ statusId: "status_in_review" });
    expect((await task(first)).work).toBeUndefined();
    expect((await events(first)).filter((e) => e.kind.startsWith("work_"))).toMatchObject([
      { kind: "work_started", payload: { work } },
      { kind: "work_ended", payload: { work, outcome: "completed" } },
    ]);
    const lost = await start("PAY-2", "Check receipts");
    await expect.poll(() => task(second)).toMatchObject({ work: { agentName: "Codex" } });
    await service.restart(async () => {
      // The agent that has a Task gets its requirements again without the Service, and can report.
      const token = await start("PAY-2", "Check receipts");
      expect((await report(lost, "--gave-up")).code).not.toBe(0);
      expect((await report(token, "--gave-up")).code).toBe(0);
    });
    await expect
      .poll(async () => (await events(second)).filter((e) => e.kind.startsWith("work_")), {
        timeout: 30_000,
      })
      .toMatchObject([
        { kind: "work_started" },
        { kind: "work_ended", payload: { outcome: "abandoned" } },
      ]);
    expect(await task(second)).toMatchObject({
      statusId: "status_in_progress",
      assignee: { accountId: owner.accountId },
    });
    expect((await task(second)).work).toBeUndefined();
    expect(JSON.stringify(await events(second))).not.toContain("Private report");
    expect(JSON.stringify(await events(first))).not.toContain("Private report");
  },
);

workTest(
  "a restarted daemon accepts the original report and terminal closure releases work",
  async (work) => {
    const { start, report, task, events, first, second, address, core, restart } = work;
    const token = await start("PAY-1", "Reconcile payments");
    await expect.poll(() => task(first)).toMatchObject({ work: { agentName: "Codex" } });
    await restart();
    expect((await report(token, "--done")).code).toBe(0);
    await expect.poll(() => task(first)).toMatchObject({ statusId: "status_in_review" });
    await start("PAY-2", "Check receipts");
    await expect.poll(() => task(second)).toMatchObject({ work: { agentName: "Codex" } });
    expect(
      (await coreRpc(core.socketPath, "terminal.kill", { terminal: address })).error,
    ).toBeUndefined();
    await expect
      .poll(async () => (await events(second)).filter((e) => e.kind.startsWith("work_")), {
        timeout: 15_000,
      })
      .toMatchObject([
        { kind: "work_started" },
        { kind: "work_ended", payload: { outcome: "lost" } },
      ]);
    expect((await task(second)).work).toBeUndefined();
    expect((await task(second)).statusId).toBe("status_in_progress");
  },
);

workTest(
  "Workspace cancellation invalidates reports and leaves the agent terminal live",
  async (work) => {
    const { start, report, task, events, first, second, member, mutate, create, core, address } =
      work;
    const cases = [
      [first, "Reconcile payments", { assignee: null }, "The Task was unassigned."],
      [
        second,
        "Check receipts",
        { assignee: { kind: "member", accountId: member.accountId } },
        "The Task was reassigned.",
      ],
      [create("Close"), "Close", { statusId: "status_accepted" }, "The Task was closed."],
      [create("Delete"), "Delete", null, "The Task was deleted."],
    ] as const;
    for (const [id, title, patch, reason] of cases) {
      const token = await start(id, title);
      await expect.poll(() => task(id)).toMatchObject({ work: { agentName: "Codex" } });
      await mutate(patch ? "tasks.update" : "tasks.delete", { id, ...patch });
      if (patch) {
        await expect
          .poll(async () => (await events(id)).filter((e) => e.kind.startsWith("work_")))
          .toMatchObject([
            { kind: "work_started" },
            { kind: "work_ended", payload: { outcome: "canceled" } },
          ]);
      }
      if (patch === null) await work.restart();
      const refused = await report(token, "--done");
      expect(refused.code).toBe(1);
      expect(refused.text).toBe(
        `This work was canceled. ${reason}\nNext: Stop working on this Task and do not report it again.\n`,
      );
      expect(
        (await coreRpc(core.socketPath, "terminal.get", { terminal: address })).result,
      ).toMatchObject({ state: "live", status: { app: "codex" } });
    }
  },
);

workTest(
  "a new start waits for the Service, so it never competes with another computer",
  async (work) => {
    const { first, service, start, task, mutate, env, call, events } = work;
    const other = {
      ...env,
      SIGO_STATE_DIR: join(env.HOME, "other"),
      SIGO_COMPUTER_NAME: "Ada's Mac",
    };
    const linked = runSigoCapture(other, ["computer", "link"]);
    expect(linked.code, linked.output).toBe(0);
    const list = runSigoCapture(other, ["computer", "list", "--json"]);
    const computers = z
      .object({ computers: z.array(z.object({ id: z.string(), local: z.boolean() })) })
      .parse(JSON.parse(list.stdout)).computers;
    const environmentId = z.string().parse(computers.find((c) => c.local)?.id);
    const refusal = (result: { code: number | null; text: string }) => {
      expect(result.code, result.text).toBe(1);
      return JSON.parse(result.text).error;
    };
    await service.restart(async () => {
      expect(refusal(await call("task", "start", "PAY-1", "--json"))).toMatchObject({
        message: "The Service did not answer, so the Tasks on this computer may be out of date.",
        next: expect.stringContaining("Check the connection to the Service"),
      });
    });
    await mutate("tasks.startWork", {
      taskId: first,
      environmentId,
      agentName: "Claude Code",
      startedAt: Date.now(),
    });
    const winner = (await task(first)).work;
    expect(winner).toMatchObject({ environmentId });
    expect(refusal(await call("task", "start", "PAY-1", "--json"))).toEqual({
      code: "failed",
      message: `This Task is already being worked on ${winner?.environmentName}.`,
      next: "Wait for that computer to finish. If the agent there is gone, a person can end its work on the page of the Task.",
    });
    expect((await events(first)).filter((e) => e.kind.startsWith("work_"))).toMatchObject([
      { kind: "work_started", payload: { work: winner } },
    ]);
    // Neither refusal left anything behind in the terminal.
    await start("PAY-2", "Check receipts");
  },
);

workTest(
  "an agent outside of a terminal starts, reports, is taken over and is ended",
  async (work) => {
    const { env, first, second, task, events, mutate, start, core, address } = work;
    const directory = join(env.HOME, "Project files");
    mkdirSync(directory);
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=ada@example.test", ...args], {
        cwd: directory,
      });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "Start");
    const shell = work.outside(directory);
    const codex = { CODEX_THREAD_ID: randomUUID() };
    const claude = { CLAUDECODE: "1" };
    const history = async (id: string) =>
      (await events(id))
        .filter((event) => event.kind.startsWith("work_"))
        .map(({ kind, payload }) =>
          payload && "outcome" in payload && payload.outcome ? payload.outcome : kind,
        );
    const sigo = compiledSigo();

    expect(shell(`${sigo} task start PAY-1`).text).toContain("This shell names no agent.");
    expect(shell(`${sigo} task start PAY-1`, { ...codex, ...claude }).text).toContain(
      "This shell names more than one agent: Claude Code and Codex.",
    );
    const started = shell(`${sigo} task start PAY-1`, codex);
    expect(started.code, started.text).toBe(0);
    expect(started.text).toContain("Task: Reconcile payments\n\nCheck every invoice");
    expect(started.text).toContain(`Work in ${realpathSync(directory)}.`);
    await expect
      .poll(() => task(first))
      .toMatchObject({
        statusId: "status_in_progress",
        work: { agentName: "Codex" },
      });
    expect(shell(printedCommand(started.text, "task view")).text).toContain("Codex on ");
    writeFileSync(join(directory, "first.txt"), "one\n");

    const refused = shell(`${sigo} task start PAY-1`, claude);
    expect(refused.code).toBe(1);
    expect(refused.text).toContain("This Task is already being worked on this computer.");
    const taken = shell(printedCommand(refused.text, "--take-over"), claude);
    expect(taken.code, taken.text).toBe(0);
    await expect.poll(() => task(first)).toMatchObject({ work: { agentName: "Claude Code" } });
    writeFileSync(join(directory, "second.txt"), "two\n");
    const late = shell(printedCommand(started.text, "--done"));
    expect(late).toEqual({
      code: 1,
      text: "Another agent took this Task over, so Sigo does not take this report.\nNext: Stop working on this task and do not run the command again.\n",
    });
    const reported = shell(printedCommand(taken.text, "--done"));
    expect(reported.code, reported.text).toBe(0);
    await expect.poll(() => task(first)).toMatchObject({ statusId: "status_in_review" });
    expect(await history(first)).toEqual(["work_started", "lost", "work_started", "completed"]);

    // What changed stays on the computer, counted from the first of the two agents.
    const bots = new DatabaseSync(join(env.SIGO_STATE_DIR, "bots.sqlite"), { readOnly: true });
    const stored = bots.prepare("SELECT changes FROM attempt_workspace_evidence").get();
    bots.close();
    expect(stored?.changes).toContain('"first.txt"');
    expect(stored?.changes).toContain('"second.txt"');
    expect(JSON.stringify(await events(first))).not.toContain("second.txt");

    // The person ends the work on the Task page while the agent goes on.
    const ended = shell(`${sigo} task start PAY-2`, codex);
    await expect.poll(() => task(second)).toMatchObject({ work: { agentName: "Codex" } });
    const current = z
      .object({ id: z.string(), environmentId: z.string() })
      .parse((await task(second)).work);
    await mutate("tasks.endWork", {
      taskId: second,
      workId: current.id,
      environmentId: current.environmentId,
      outcome: "canceled",
    });
    expect((await task(second)).work).toBeUndefined();
    await expect
      .poll(() => shell(printedCommand(ended.text, "--done")).text)
      .toBe(
        "This work was canceled. Its Assignee ended it on the page of the Task.\nNext: Stop working on this Task and do not report it again.\n",
      );
    expect(await history(second)).toEqual(["work_started", "canceled"]);

    // Nothing has to be taken over then, and an agent in a terminal can go on. It is left alone when
    // one outside takes its Task.
    const token = await start("PAY-2", "Check receipts");
    await expect.poll(() => task(second)).toMatchObject({ work: { agentName: "Codex" } });
    expect(shell(`${sigo} task start PAY-2 --take-over --via 'My agent'`).code).toBe(0);
    await expect.poll(() => task(second)).toMatchObject({ work: { agentName: "My agent" } });
    expect((await work.report(token, "--done")).text).toContain(
      "Another agent took this Task over",
    );
    expect(
      (await coreRpc(core.socketPath, "terminal.get", { terminal: address })).result,
    ).toMatchObject({ state: "live" });
  },
);

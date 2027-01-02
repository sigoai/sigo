import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { compiledSigo } from "./host-daemon-fixture.ts";
import { workTest, type Work } from "./workspace-work-fixture.ts";

test.use({ trace: "off", screenshot: "off", video: "off" });

// The result of a Workspace Task from the report of an agent to the decision of a person (ADR-0132).

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const ITEMS = ["Opens within 300 ms", "VoiceOver reads the price"] as const;
const CHECKLIST = `The pay button does nothing.\n\n${ITEMS.map((item) => `- [ ] ${item}`).join("\n")}`;
const FINDINGS = [
  { item: ITEMS[0], finding: "met", note: "120 ms at most" },
  { item: ITEMS[1], finding: "not verified", note: "No device at hand" },
];

const viewSchema = z.object({
  task: z.object({ waitingOn: z.array(z.object({ identifier: z.string().nullable() })) }),
  deliveries: z.array(
    z.object({
      revision: z.number(),
      summary: z.string(),
      queued: z.boolean().optional(),
      files: z.array(z.object({ id: z.string(), name: z.string() })),
      source: z.object({ kind: z.string() }).loose(),
      decision: z.object({ kind: z.string(), feedback: z.string().optional() }).nullable(),
    }),
  ),
});

/** What the tests do on the command line of the person, who has the Tasks PAY-1 and PAY-2 already. */
function commands({ cli }: Work) {
  const json = (...args: string[]) => {
    const result = cli(...args, "--json");
    expect(result.code, result.output).toBe(0);
    return JSON.parse(result.stdout);
  };
  const view = (key: string) => viewSchema.parse(json("task", "view", key));
  return {
    json,
    view,
    create: (title: string, ...args: string[]) =>
      z.object({ task: z.object({ id: z.string() }) }).parse(json("task", "create", title, ...args))
        .task.id,
    waitsOn: (key: string) => view(key).task.waitingOn.map(({ identifier }) => identifier),
  };
}

/** The printed command with another report in it. */
function withReport(done: string, report: object, summary = "The button listens to pointerup.") {
  const [command = ""] = done.split("<<'REPORT'\n");
  return `${command.replace(/--summary '[^']*'/, `--summary '${summary}'`)}<<'REPORT'\n${JSON.stringify(report)}\nREPORT`;
}

workTest(
  "an agent outside of a terminal delivers, is asked for changes and delivers again until a person accepts",
  async (work, { openTask }) => {
    const { create, view, waitsOn } = commands(work);
    const pay = create("Fix Safari pay click", "--description", CHECKLIST);
    create("Tell the merchants", "--blocked-by", "PAY-3");
    const directory = join(work.env.HOME, "shop");
    mkdirSync(join(directory, "shots"), { recursive: true });
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=ada@example.test", ...args], {
        cwd: directory,
      });
    git("init", "-q", "-b", "fix/safari-pay");
    git("commit", "-q", "--allow-empty", "-m", "Start");
    const shell = work.outside(directory);
    const agent = { CLAUDECODE: "1" };
    const begin = () => {
      const started = shell(`${compiledSigo()} task start PAY-3`, agent);
      expect(started.code, started.text).toBe(0);
      const done = started.text.match(/\S+ attempt report .*--done[^]*?\nREPORT$/m)?.[0];
      return { text: started.text, done: z.string().parse(done) };
    };

    const { done } = begin();
    for (const item of ITEMS) expect(done).toContain(item);
    writeFileSync(join(directory, "pay-button.ts"), "listen('pointerup');\n");
    writeFileSync(join(directory, "shots/after.png"), PNG);
    writeFileSync(join(directory, "trace.log"), "opened in 120 ms\n");
    const report = {
      checklist: FINDINGS,
      checks: [{ name: "pnpm test", result: "passed", url: "https://ci.example.test/runs/7" }],
      pullRequest: "https://github.com/acme/shop/pull/12",
      files: ["shots/after.png", "trace.log"],
    };

    // A report that answers less, or something else, ends nothing and says what is wrong.
    const incomplete = shell(withReport(done, { ...report, checklist: FINDINGS.slice(0, 1) }));
    expect(incomplete.code, incomplete.text).not.toBe(0);
    expect(incomplete.text).toContain(ITEMS[1]);
    const invented = { item: "Looks nice", finding: "met" };
    const unknown = shell(withReport(done, { ...report, checklist: [...FINDINGS, invented] }));
    expect(unknown.code, unknown.text).not.toBe(0);
    expect(unknown.text).toContain("Looks nice");
    expect((await work.task(pay)).work).toBeDefined();
    const reported = shell(withReport(done, report));
    expect(reported.code, reported.text).toBe(0);
    await expect
      .poll(() => work.task(pay))
      .toMatchObject({ statusId: "status_in_review", delivery: { revision: 1, state: "open" } });
    expect(shell(withReport(done, report)).code).not.toBe(0);

    // The page shows what the agent says and what Sigo read, and nothing about where that was.
    const page = await openTask("PAY-3");
    const result = page.getByRole("region", { name: /^Result/ });
    await expect(result).toContainText("r1");
    await expect(result).toContainText("The button listens to pointerup.");
    // The verdicts stand in the description, in the order of its checklist.
    await expect(result.getByRole("list", { name: "Checklist" })).toHaveCount(0);
    const unverified = page.locator('li[data-verdict="not_verified"]');
    await expect(unverified).toContainText("VoiceOver reads the price");
    await expect(unverified).toContainText("No device at hand");
    await result.getByRole("button", { name: /check(s)? passed/ }).click();
    await expect(result.getByRole("link", { name: "Open pnpm test" })).toHaveAttribute(
      "href",
      "https://ci.example.test/runs/7",
    );
    await expect(result.getByRole("link", { name: /Pull request/ })).toContainText("acme/shop#12");
    await expect(result).toContainText("fix/safari-pay");
    await result.getByRole("button", { name: /changed file/ }).click();
    await expect(result.getByRole("list", { name: "Changed files" })).toContainText(
      "pay-button.ts",
    );
    await result.getByRole("button", { name: "Open after.png" }).click();
    await expect(page.getByRole("dialog", { name: "after.png" }).getByRole("img")).toBeVisible();
    await page.keyboard.press("Escape");
    const saving = page.waitForEvent("download");
    await result.getByRole("button", { name: /trace\.log/ }).click();
    expect((await saving).suggestedFilename()).toBe("trace.log");
    const published = JSON.stringify(view("PAY-3").deliveries);
    expect(published).not.toContain(work.env.HOME);
    expect(published).not.toContain("listen(");

    // Outside of its top-level Task the blocker holds until a person accepts.
    expect(waitsOn("PAY-4")).toEqual(["PAY-3"]);
    const step = page.getByRole("region", { name: "r1 waits for your review" });
    await expect(step).toContainText("1 not verified");
    await step.getByRole("button", { name: /^Request changes/ }).click();
    await page
      .getByRole("textbox", { name: "What should change in r1?" })
      .fill("Keep the word Pay.\nRead the price after it.");
    await expect(page.getByRole("button", { name: /^Send/ })).toBeEnabled();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.getByRole("region", { name: "You asked for changes" })).toBeVisible();
    await expect.poll(() => work.task(pay)).toMatchObject({ statusId: "status_changes_requested" });

    await expect
      .poll(() => view("PAY-3").deliveries[0]?.decision?.feedback)
      .toBe("Keep the word Pay.\nRead the price after it.");
    const again = begin();
    expect(again.text).toContain("looked at r1 of the result and asks for these changes:");
    expect(again.text).toContain("Keep the word Pay.\nRead the price after it.");
    await expect(page.getByRole("region", { name: "You asked for changes" })).toHaveCount(0);
    writeFileSync(join(directory, "pay-button.ts"), "listen('pointerup', 'Pay');\n");
    const second = shell(withReport(again.done, { checklist: FINDINGS }, "It says Pay again."));
    expect(second.code, second.text).toBe(0);

    await expect(page.getByRole("region", { name: "r2 waits for your review" })).toBeVisible();
    await expect(result).toContainText("It says Pay again.");
    await result.getByRole("button", { name: /^r1 by .+ You asked for changes/ }).click();
    await expect(result).toContainText("The button listens to pointerup.");
    // An agent does not decide, whatever it runs.
    const closing = shell(`${compiledSigo()} task done PAY-3`, agent);
    expect(closing.code, closing.text).not.toBe(0);
    expect(closing.text).toContain("review");
    await page.getByRole("button", { name: /^Accept/ }).click();
    await expect(result).toContainText(/r2 by .+, accepted by you/);
    await expect.poll(() => work.task(pay)).toMatchObject({ statusId: "status_accepted" });
    await expect.poll(() => waitsOn("PAY-4")).toEqual([]);
    await expect(page.getByRole("region", { name: "Activity", exact: true })).toContainText(
      "accepted r2",
    );
    const text = work.cli("task", "view", "PAY-3").stdout;
    expect(text).toContain("Result: r2, accepted by");
    expect(text).toContain("Earlier: r1, changes requested by");
    await page.close();
  },
);

workTest(
  "a report from a terminal without a connection arrives once after a restart, with its files",
  async (work) => {
    const { create, view, json, waitsOn } = commands(work);
    // Inside one top-level Task a delivered blocker lets go before a person has looked.
    create("Checkout", "--status", "Todo");
    const first = create("Fix the button", "--parent", "PAY-3", "--description", CHECKLIST);
    create("Measure it", "--parent", "PAY-3", "--blocked-by", "PAY-4");
    writeFileSync(join(work.env.HOME, "after.png"), PNG);
    writeFileSync(
      join(work.env.HOME, "report.json"),
      JSON.stringify({ checklist: FINDINGS, files: ["after.png"] }),
    );
    const started = await work.call("task", "start", "PAY-4");
    expect(started.code, started.text).toBe(0);
    const token = z.string().parse(started.text.match(/--token (sgr_[a-z0-9]+)/)?.[1]);
    const report = (summary: string) =>
      work.call(
        "attempt",
        "report",
        "--token",
        token,
        "--done",
        "--summary",
        summary,
        "--from",
        "report.json",
      );
    await expect.poll(() => work.task(first)).toMatchObject({ work: { agentName: "Codex" } });
    expect(waitsOn("PAY-5")).toEqual(["PAY-4"]);

    await work.service.restart(async () => {
      const sent = await report("Done on the train");
      expect(sent.code, sent.text).toBe(0);
      expect(sent.text).toContain("It is sent as soon as this computer is online.");
      expect((await report("Once more")).code).not.toBe(0);
      const [delivery] = view("PAY-4").deliveries;
      expect(delivery).toMatchObject({ revision: 1, queued: true, decision: null });
      expect(work.cli("task", "view", "PAY-4").stdout).toContain(
        "Result: r1, waits on this computer and is sent when it is online",
      );
      expect(waitsOn("PAY-5")).toEqual([]);
      // What the agent used is gone, and the daemon starts again before there is a connection.
      writeFileSync(join(work.env.HOME, "after.png"), "");
      await work.restart();
    });
    await expect
      .poll(() => work.task(first), { timeout: 40_000 })
      .toMatchObject({ statusId: "status_in_review", delivery: { revision: 1, state: "open" } });
    const ended = (await work.events(first)).filter(({ kind }) => kind === "work_ended");
    expect(ended).toMatchObject([{ payload: { outcome: "completed", revision: 1 } }]);
    await expect.poll(() => view("PAY-4").deliveries[0]?.queued ?? false).toBe(false);
    const { deliveries } = view("PAY-4");
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      summary: "Done on the train",
      files: [{ name: "after.png" }],
    });
    const file = await work.service.fetch(
      `/v1/workspaces/${work.workspace}/attachments/${deliveries[0]?.files[0]?.id}`,
      { headers: { Authorization: `Bearer ${work.owner.sessionToken}` } },
    );
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(PNG);
    expect(json("workspace", "unsent").changes ?? []).toEqual([]);

    // A blocker with changes to make holds again what has not started.
    expect(waitsOn("PAY-5")).toEqual([]);
    await work.mutate("tasks.decideDelivery", {
      taskId: first,
      revision: 1,
      decision: "changes_requested",
      feedback: "Too slow",
    });
    await expect.poll(() => waitsOn("PAY-5")).toEqual(["PAY-4"]);
    const next = await work.call("task", "start", "PAY-4");
    expect(next.code, next.text).toBe(0);
    expect(next.text).toContain("Too slow");
  },
);

workTest("a result that the Service refuses is kept with the reason", async (work) => {
  const { create, json } = commands(work);
  const id = create("Fix the button");
  const started = await work.call("task", "start", "PAY-3");
  const token = z.string().parse(started.text.match(/--token (sgr_[a-z0-9]+)/)?.[1]);
  await expect.poll(() => work.task(id)).toMatchObject({ work: { agentName: "Codex" } });
  const { work: current } = await work.task(id);
  await work.service.restart(async () => {
    const reported = await work.call(
      "attempt",
      "report",
      "--token",
      token,
      "--done",
      "--summary",
      "Finished on the train",
    );
    expect(reported.code, reported.text).toBe(0);
    await work.stop();
  });
  // The person ends the work before this computer is online again.
  await work.mutate("tasks.endWork", {
    taskId: id,
    workId: current?.id,
    environmentId: current?.environmentId,
    outcome: "canceled",
  });
  await work.restart();
  await expect
    .poll(() => json("workspace", "unsent").changes, { timeout: 40_000 })
    .toMatchObject([{ state: "refused", mutationType: "tasks.deliver" }]);
  expect(JSON.stringify(json("workspace", "unsent"))).toContain("Finished on the train");
  expect((await work.task(id)).delivery).toBeUndefined();
});

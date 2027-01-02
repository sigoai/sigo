import { expect, test } from "@playwright/test";
import { z } from "zod";

import { withProjectCli } from "./cli-project-fixture.ts";
import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(120_000);

test("compiled CLI creates a Project, records evidence and a decision, and finishes it", async () => {
  await withProjectCli((env, accountId) => {
    const command = (...args: string[]) => {
      const result = runSigoCapture(env, [...args, "--json"]);
      expect(result.code, result.output).toBe(0);
      return JSON.parse(result.stdout);
    };
    const project = (...args: string[]) => command("project", ...args);
    const id = z
      .uuid()
      .parse(project("create", "Receipts", "--summary", "Every payment has a receipt.").project.id);
    const outcome = z.uuid().parse(project("outcome", "add", id, "Receipts are downloadable").id);
    const task = command(
      "task",
      "create",
      "Check downloads",
      "--project",
      id,
      "--outcome",
      outcome,
    );
    expect(task.task).toMatchObject({ projectId: id, outcomeId: outcome });
    const url = "https://example.test/receipts";
    project("evidence", "add", id, outcome, "--url", url);
    project("decision", "add", id, "Keep the original receipt after a refund.");
    project("outcome", "mark-met", id, outcome);
    project("finish", id);
    expect(project("view", id)).toMatchObject({
      project: { id, status: "completed", leadAccountId: accountId },
      outcomes: [{ id: outcome, sentence: "Receipts are downloadable" }],
      progress: { completed: 1, total: 1, ratio: 1 },
      evidence: [{ outcomeId: outcome, kind: "link", url }],
      decisions: [
        { authorAccountId: accountId, text: "Keep the original receipt after a refund." },
      ],
    });
  });
});

test("compiled CLI lists, attaches and removes evidence in the Service and offline", async () => {
  await withProjectCli(async (env, _accountId, service) => {
    const project = (...args: string[]) => {
      const result = runSigoCapture(env, ["project", ...args, "--json"]);
      expect(result.code, result.output).toBe(0);
      return JSON.parse(result.stdout);
    };
    const shortId = z.string().parse(project("create", "Receipts").project.shortId);
    const first = z.uuid().parse(project("outcome", "add", shortId, "Receipts arrive").id);
    const view = () => project("view", shortId);
    const evidence = (...args: string[]) =>
      project("evidence", args[0]!, shortId, first, ...args.slice(1));
    const check = evidence(
      "add",
      "--command",
      "\uFEFFpnpm test ",
      "--summary",
      "12 tests passed\n",
    );
    expect(check).toMatchObject({
      queued: false,
      evidence: { kind: "check", command: "pnpm test", summary: "12 tests passed" },
    });
    expect(evidence("list")).toMatchObject({ evidence: [check.evidence] });
    expect(view()).toMatchObject({ evidence: [check.evidence] });
    expect(evidence("remove", check.id)).toMatchObject({ queued: false, evidence: check.evidence });
    const url = "https://example.org/pulls?filter=one#issue";
    const link = evidence("add", "--url", url + " ");
    expect(link).toMatchObject({ queued: false, evidence: { kind: "link", url } });
    expect(evidence("remove", link.id)).toMatchObject({ evidence: link.evidence });
    for (const args of [
      ["--command", "pnpm test", "--summary", "12\npassed"],
      ["--command", "pnpm test", "--summary", "\u0085passed"],
      ["--url", "https://example.org/a b"],
    ]) {
      const invalid = runSigoCapture(env, [
        "project",
        "evidence",
        "add",
        shortId,
        first,
        ...args,
        "--json",
      ]);
      expect(invalid.code, invalid.output).toBe(2);
    }
    expect(evidence("list")).toMatchObject({ evidence: [] });
    const daemon = runHostDaemon(env, 15_000);
    try {
      await daemon.origin;
      await expect
        .poll(() => runSigoCapture(env, ["project", "view", shortId, "--json"]).code)
        .toBe(0);
      await service.restart(async () => {
        const linked = evidence("add", "--url", "https://example.org/report ", "--no-wait");
        expect(linked).toMatchObject({ queued: true, evidence: null });
        expect(view()).toMatchObject({
          evidence: [
            { id: linked.id, kind: "link", outcomeId: first, url: "https://example.org/report" },
          ],
        });
        expect(evidence("remove", linked.id, "--no-wait")).toMatchObject({ queued: true });
        expect(view()).toMatchObject({ evidence: [] });
      });
    } finally {
      await daemon.stop();
    }
  });
});

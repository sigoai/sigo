import { expect, test } from "@playwright/test";
import { z } from "zod";

import { withProjectCli } from "./cli-project-fixture.ts";
import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(120_000);

test("compiled CLI lists, adds, edits and takes back Project decisions over HTTP", async () => {
  await withProjectCli((env, accountId) => {
    const project = (...args: string[]) => {
      const result = runSigoCapture(env, ["project", ...args, "--json"]);
      expect(result.code, result.output).toBe(0);
      return JSON.parse(result.stdout);
    };
    const { id: projectId } = project("create", "Receipts").project;
    const decision = (...args: string[]) =>
      project("decision", args[0]!, projectId, ...args.slice(1));
    const added = decision("add", "退款以银行到账时间为准");
    const id = z.uuid().parse(added.id);
    expect(added).toMatchObject({
      type: "project_decision_write",
      projectId,
      queued: false,
      decision: {
        id,
        projectId,
        text: "退款以银行到账时间为准",
        authorAccountId: accountId,
        createdAt: expect.any(Number),
        takenBackAt: null,
      },
    });
    const edited = decision("edit", id, "Use the settlement date").decision;
    expect(edited).toEqual({ ...added.decision, text: "Use the settlement date" });
    project("edit", projectId, "--status", "completed");
    expect(decision("list")).toMatchObject({ decisions: [edited] });
    expect(project("view", projectId)).toMatchObject({ decisions: [edited] });
    expect(decision("take-back", id).decision).toMatchObject({ takenBackAt: expect.any(Number) });
    expect(decision("list")).toMatchObject({ decisions: [] });
  });
});

test("compiled CLI projects queued decisions offline and replays them on reconnect", async () => {
  await withProjectCli(async (env, accountId, service) => {
    const daemon = runHostDaemon(env, 15_000);
    try {
      await daemon.origin;
      await expect.poll(() => runSigoCapture(env, ["project", "list", "--json"]).code).toBe(0);
      const project = (...args: string[]) => {
        const result = runSigoCapture(env, ["project", ...args, "--json"]);
        expect(result.code, result.output).toBe(0);
        return JSON.parse(result.stdout);
      };
      const projectId = z.uuid().parse(project("create", "Receipts").project.id);
      const decision = (...args: string[]) =>
        project("decision", args[0]!, projectId, ...args.slice(1));
      const confirmed = decision("add", "Send receipts daily");
      expect(confirmed).toMatchObject({ queued: false, decision: { authorAccountId: accountId } });
      expect(decision("list")).toMatchObject({ decisions: [confirmed.decision] });
      await service.restart(async () => {
        const queued = decision("add", "Send receipts weekly", "--no-wait");
        expect(queued).toMatchObject({ queued: true, decision: null });
        decision("edit", queued.id, "Send receipts monthly", "--no-wait");
        expect(decision("list")).toMatchObject({
          decisions: [
            { id: queued.id, text: "Send receipts monthly", authorAccountId: accountId },
            confirmed.decision,
          ],
        });
        decision("take-back", confirmed.id, "--no-wait");
        expect(decision("list")).toMatchObject({ decisions: [{ id: queued.id }] });
      });
      const read = () =>
        runSigoCapture({ ...env, SIGO_STATE_DIR: env.SIGO_STATE_DIR + "-direct" }, [
          "project",
          "decision",
          "list",
          projectId,
          "--json",
        ]);
      await expect
        .poll(() => {
          const result = read();
          return result.code === 0 ? JSON.parse(result.stdout).decisions : null;
        })
        .toMatchObject([{ text: "Send receipts monthly", authorAccountId: accountId }]);
    } finally {
      await daemon.stop();
    }
  });
});

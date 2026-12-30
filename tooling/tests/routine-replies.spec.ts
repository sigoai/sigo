import { execFileSync } from "node:child_process";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { reporter, fetchRoutineDetail } from "./rust-routines-fixture.ts";

test("owner replies continue the Routine context and leave its report unchanged", async () => {
  const { owner, close, start, requests, botId } = await reporter();
  try {
    const hit = await start();
    await expect.poll(() => requests.length).toBe(1);
    const report = "Two open PRs.";
    requests[0]!.reply.send(report + "\nFirst PR 22, second PR 39.");
    requests[0]!.reply.finish();
    await expect.poll(hit).toMatchObject({ state: { kind: "reported", report } });
    const conversationId = (await hit())!.conversationId;
    const transcript = async () =>
      JSON.stringify(
        await (await owner("/api/bots/routine-conversation", { botId, conversationId })).json(),
      );
    const read = await owner("/api/bots/mark-read", { botId, conversationId, readSeq: 3 });
    expect(await read.json()).toMatchObject({ bot: { unread: false } });
    const other = await owner("/api/bots/create", {
      name: "Reader",
      preset: "blank",
      avatar: { seed: 3, tone: 1 },
    });
    const second = z.object({ bot: z.object({ id: z.string() }) }).parse(await other.json());
    const wrongBot = await owner("/api/bots/message", {
      botId: second.bot.id,
      conversationId,
      text: "Wrong Bot",
      operationId: crypto.randomUUID(),
    });
    expect(await wrongBot.json()).toMatchObject({ error: "invalid_request" });
    const send = async (text: string) =>
      (
        await owner("/api/bots/message", {
          botId,
          conversationId,
          text,
          operationId: crypto.randomUUID(),
        })
      ).json();
    expect(await send("merge the second one")).toMatchObject({ conversationId, steered: false });
    await expect.poll(() => requests.length).toBe(2);
    expect(requests[1]!.body).toContain("First PR 22, second PR 39.");
    expect(requests[1]!.body).toContain("merge the second one");
    expect(requests[1]!.body).not.toContain("routine_nothing_to_report");
    expect(await send("wait for CI")).toMatchObject({ conversationId, steered: true });
    requests[1]!.reply.send("PR 39.");
    requests[1]!.reply.finish();
    await expect.poll(() => requests.length).toBe(3);
    expect(requests[2]!.body).toContain("wait for CI");
    requests[2]!.reply.send("Waiting for CI on PR 39.");
    requests[2]!.reply.finish();
    await expect.poll(transcript).toContain("Waiting for CI on PR 39.");
    const { turnId } = z.object({ turnId: z.string() }).parse(await send("Check again"));
    await expect.poll(() => requests.length).toBe(4);
    expect(
      await (await owner("/api/bots/stop", { botId, conversationId, turnId })).json(),
    ).toMatchObject({ status: "stopped" });
    expect((await hit())!.state).toEqual({ kind: "reported", report });
  } finally {
    await close();
  }
});

test("the original hit and the owner's reply outlive a hundred later starts", async () => {
  const { owner, close, start, requests, botId, stateDirectory, routine } = await reporter();
  try {
    const first = await start();
    await expect.poll(() => requests.length).toBe(1);
    requests[0]!.reply.send("One open PR.");
    requests[0]!.reply.finish();
    await expect.poll(first).toMatchObject({ state: { kind: "reported" } });
    const conversationId = (await first())!.conversationId;
    expect(
      (
        await owner("/api/bots/message", {
          botId,
          conversationId,
          text: "Keep this one.",
          operationId: crypto.randomUUID(),
        })
      ).ok,
    ).toBe(true);
    await expect.poll(() => requests.length).toBe(2);
    requests[1]!.reply.send("Noted.");
    requests[1]!.reply.finish();
    const transcript = async () =>
      JSON.stringify(
        await (await owner("/api/bots/routine-conversation", { botId, conversationId })).json(),
      );
    await expect.poll(transcript).toContain("Noted.");

    // Seed the intervening quiet days and let a real admission apply retention.
    execFileSync("sqlite3", [
      join(stateDirectory, "bots.sqlite"),
      `
      WITH RECURSIVE days(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM days WHERE n<100)
      INSERT INTO routine_hits (id,operation_id,routine_id,bot_id,turn_id,conversation_id,name,instructions,
        trigger_kind,trigger_summary,trigger_input,manual,scheduled_for,created_at,tainted,status,finished_at)
      SELECT 'hit_day_'||n,'op_day_'||n,routine_id,bot_id,'turn_day_'||n,'conv_day_'||n,name,instructions,
        trigger_kind,trigger_summary,trigger_input,0,scheduled_for+n,created_at+n,0,'quiet',finished_at+n
      FROM routine_hits CROSS JOIN days;
    `,
    ]);
    await start();
    const retained = (await fetchRoutineDetail(owner, routine.id)).hits;
    expect(retained).toHaveLength(101);
    expect(retained.at(-1)?.conversationId).toBe(conversationId);
    expect(await transcript()).toContain("Keep this one.");
    await expect.poll(() => requests.length).toBe(3);
    requests[2]!.reply.call("routine_nothing_to_report", {});
  } finally {
    await close();
  }
});

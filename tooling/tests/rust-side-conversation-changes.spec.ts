import { expect, test } from "@playwright/test";
import { z } from "zod";

import { listLocalTasks } from "../../contexts/bots/src/client.ts";
import { createDaemonRpcClient } from "../../packages/daemon-protocol/src/index.ts";
import { runHostDaemon } from "./host-daemon-fixture.ts";
import { localOwnerFetch } from "./local-environment.ts";
import { connectProtoLocalDaemon } from "./proto-backend/index.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";
import { fetchRoutineDetail, reporter } from "./rust-routines-fixture.ts";
import { conversations, followBot, inStore } from "./rust-side-conversations-fixture.ts";

const NAME = "bot_name_conversation";
const READ = "bot_read_conversations";

const refusalSchema = z.object({ error: z.string(), message: z.string() });

test("the owner names a Side conversation, and no later name by the Bot replaces it", async () => {
  const fixture = await reporter();
  const { requests, stateDirectory, botId, close } = fixture;
  const { open, sent, list, texts, rename } = conversations(fixture);
  const stream = await followBot(stateDirectory, botId);
  const title = async (id: string) => {
    const { title, titleSource } = (await list()).find((conversation) => conversation.id === id)!;
    return { title, titleSource };
  };
  try {
    const side = open("Polish the silver kettle");
    await sent(side.response);
    await expect.poll(() => requests.length).toBe(1);
    expect(await title(side.id)).toEqual({
      title: "Polish the silver kettle",
      titleSource: "first_words",
    });

    // A blank name keeps the one it has, and whose name that is.
    expect(await rename(side.id, "  \n ")).toMatchObject({
      title: "Polish the silver kettle",
      titleSource: "first_words",
    });

    // The owner names it while its first turn runs: the name is one line, and it is the owner's.
    expect(await rename(side.id, "  Kettle\ncare ")).toMatchObject({
      id: side.id,
      title: "Kettle care",
      titleSource: "owner",
    });
    expect(await title(side.id)).toEqual({ title: "Kettle care", titleSource: "owner" });
    await expect
      .poll(() =>
        stream.events.flatMap((event) =>
          event.kind === "conversation_updated" && event.conversation.id === side.id
            ? [event.conversation.title]
            : [],
        ),
      )
      .toContain("Kettle care");

    // The Bot still has its naming tool in this first turn, and its name changes nothing.
    requests[0]!.reply.send("It shines.");
    requests[0]!.reply.call(NAME, { title: "Silver kettle" });
    await expect.poll(async () => (await texts(side.id)).join("\n")).toContain("It shines.");
    expect(await title(side.id)).toEqual({ title: "Kettle care", titleSource: "owner" });
    expect(await rename(side.id, "")).toMatchObject({ title: "Kettle care", titleSource: "owner" });
    expect(JSON.stringify(stream.events)).not.toContain("Silver kettle");
  } finally {
    await stream.close();
    await close();
  }
});

test("an archived Side conversation is listed and read, counts for no unread, and a message brings it back", async () => {
  const fixture = await reporter();
  const { owner, requests, stateDirectory, botId, close } = fixture;
  const { main, open, send, sent, list, texts, answer, archive } = conversations(fixture);
  const stream = await followBot(stateDirectory, botId);
  const botUnread = async () =>
    z
      .object({ bot: z.object({ unread: z.boolean() }) })
      .parse(await (await owner(BOT_API_PATHS.get, { botId })).json()).bot.unread;
  const answered = (id: string, text: string) =>
    expect.poll(async () => (await texts(id)).join("\n")).toContain(text);
  try {
    const kept = open("Plan the amber launch");
    await sent(kept.response);
    await answer(0, "The amber plan is ready.");
    await answered(kept.id, "The amber plan is ready.");
    const side = open("Count the copper coins");
    await sent(side.response);
    await answer(1, "Seven coins.");
    await answered(side.id, "Seven coins.");
    // The owner read all but the conversation that goes to the archive.
    for (const conversationId of [main, kept.id])
      await owner(BOT_API_PATHS.markRead, { botId, conversationId, readSeq: 1_000 });
    await expect.poll(botUnread).toBe(true);

    const archived = await archive(side.id);
    expect(archived.conversation).toMatchObject({ id: side.id, title: "Count the copper coins" });
    expect(archived.conversation.archivedAt).toEqual(expect.any(Number));
    expect(archived.bot.unread).toBe(false);
    expect(await botUnread()).toBe(false);
    // It is still listed, after the ones that are not archived, and it is still read.
    expect((await list()).map(({ id, archivedAt }) => [id, archivedAt !== null])).toEqual([
      [main, false],
      [kept.id, false],
      [side.id, true],
    ]);
    expect((await texts(side.id)).join("\n")).toContain("Seven coins.");
    await expect
      .poll(() =>
        stream.events.some(
          (event) =>
            event.kind === "conversation_updated" &&
            event.conversation.id === side.id &&
            event.conversation.archivedAt !== null,
        ),
      )
      .toBe(true);
    // Archived once more, it stays archived since the same time.
    expect((await archive(side.id)).conversation.archivedAt).toBe(archived.conversation.archivedAt);

    // No call brings it back. A message does, and the message is answered there.
    await sent(send(side.id, "And the silver ones?"));
    await expect.poll(() => requests.length).toBe(3);
    expect(requests[2]!.body).toContain("Seven coins.");
    await answer(2, "Three silver coins.");
    await answered(side.id, "Three silver coins.");
    expect((await list()).map(({ id, archivedAt }) => [id, archivedAt !== null])).toEqual([
      [main, false],
      [side.id, false],
      [kept.id, false],
    ]);
    await expect.poll(botUnread).toBe(true);
  } finally {
    await stream.close();
    await close();
  }
});

test("Main, a Routine conversation and an Outside conversation refuse a name, the archive and a delete, each with its reason", async () => {
  const fixture = await reporter();
  const { owner, requests, stateDirectory, botId, routine, start, close } = fixture;
  const { main, list, texts } = conversations(fixture);
  try {
    const hit = await start();
    await expect.poll(() => requests.length).toBe(1);
    requests[0]!.reply.send("Ledger report\n39 corrections.");
    requests[0]!.reply.finish();
    await expect.poll(hit).toMatchObject({ state: { kind: "reported" } });
    const routineConversation = (await fetchRoutineDetail(owner, routine.id)).hits[0]!
      .conversationId;
    // An Outside conversation comes from a group of a chat app, so the store is told directly.
    const outside = "outside_vendor_group";
    inStore(stateDirectory, (database) => {
      database
        .prepare(
          `INSERT INTO bot_conversations (id, bot_id, kind, access_level, title, last_activity_at)
           VALUES (?, ?, 'outside', 'read', 'Vendor group', ?)`,
        )
        .run(outside, botId, Date.now());
    });

    const asked = [
      [BOT_API_PATHS.renameConversation, "renamed", { title: "Mine" }],
      [BOT_API_PATHS.archiveConversation, "archived", {}],
      [BOT_API_PATHS.deleteConversation, "deleted", {}],
    ] as const;
    const kinds = [
      [main, "the Main conversation"],
      [routineConversation, "a Routine conversation"],
      [outside, "an Outside conversation"],
    ] as const;
    for (const [conversationId, thisIs] of kinds) {
      for (const [path, word, more] of asked) {
        const response = await owner(path, { botId, conversationId, ...more });
        expect(response.status, `${path} ${conversationId}`).toBe(409);
        expect(refusalSchema.parse(await response.json())).toEqual({
          error: "bot_conversation_not_side",
          message: `Only a Side conversation can be ${word}. This is ${thisIs}.`,
        });
      }
    }
    // A conversation that the Bot does not have is told apart from one that refuses.
    for (const [path, , more] of asked.slice(0, 2)) {
      const response = await owner(path, {
        botId,
        conversationId: `side_${crypto.randomUUID()}`,
        ...more,
      });
      expect(response.status).toBe(400);
      expect(refusalSchema.parse(await response.json())).toEqual({
        error: "invalid_request",
        message: "Conversation not found for this Bot.",
      });
    }

    // Nothing changed: Main is as it was, and the two others are still read.
    expect(await list()).toMatchObject([{ id: main, scope: "main", title: "", archivedAt: null }]);
    expect((await texts(routineConversation)).join("\n")).toContain("39 corrections.");
    expect((await owner(BOT_API_PATHS.conversation, { botId, conversationId: outside })).ok).toBe(
      true,
    );
  } finally {
    await close();
  }
});

test("a delete takes the conversation, its messages and its cards, lowers Needs you and leaves its Task", async () => {
  const fixture = await reporter();
  const { owner, requests, stateDirectory, botId, routine, start, close } = fixture;
  const { main, open, send, sent, list, texts, answer, remove } = conversations(fixture);
  const stream = await followBot(stateDirectory, botId);
  const snapshot = async () =>
    z
      .object({
        bot: z.object({ needsYouCount: z.number() }),
        decisionCards: z.array(z.object({ status: z.string(), conversationId: z.string() })),
      })
      .parse(await (await owner(BOT_API_PATHS.get, { botId })).json());
  const tasks = async () => {
    const client = await connectProtoLocalDaemon(stateDirectory);
    try {
      const rpc = createDaemonRpcClient(client.session, { acceptServerStreams: false });
      return (await listLocalTasks(rpc, botId)).tasks.map(({ title, outcome }) => ({
        title,
        outcome,
      }));
    } finally {
      client.close();
    }
  };
  try {
    const hit = await start();
    await expect.poll(() => requests.length).toBe(1);
    requests[0]!.reply.send("Ledger report\n39 corrections.");
    requests[0]!.reply.finish();
    await expect.poll(hit).toMatchObject({ state: { kind: "reported" } });
    const routineConversation = (await fetchRoutineDetail(owner, routine.id)).hits[0]!
      .conversationId;
    const kept = open("Plan the amber launch");
    await sent(kept.response);
    await answer(1, "The amber plan is ready.");
    await expect
      .poll(async () => (await texts(kept.id)).join("\n"))
      .toContain("The amber plan is ready.");

    // The conversation that goes makes a Task, and then its turn waits for the owner at a card.
    const gone = open("Look at the morning brief");
    await sent(gone.response);
    await expect.poll(() => requests.length).toBe(3);
    requests[2]!.reply.call("bot_create_task", { title: "Review ledger entries" });
    await expect.poll(() => requests.length).toBe(4);
    expect(requests[3]!.body).toContain("Created Task");
    requests[3]!.reply.call(READ, { conversationId: routineConversation });
    await expect.poll(() => requests.length).toBe(5);
    requests[4]!.reply.call("bot_update_memory", { entry: "39 corrections" });
    // The Task asks in Main where its work belongs; the card of the turn is in its own conversation.
    await expect.poll(snapshot).toMatchObject({
      bot: { needsYouCount: 2 },
      decisionCards: [
        { status: "pending", conversationId: main },
        { status: "pending", conversationId: gone.id },
      ],
    });
    const before = await tasks();
    expect(before).toMatchObject([{ title: "Review ledger entries" }]);
    const mainBefore = await texts(main);

    const deleted = await remove(gone.id);
    expect(deleted).toMatchObject({ deleted: true, bot: { id: botId, needsYouCount: 1 } });
    // `Needs you` goes down by the card that went. What the Task asks in Main still waits.
    expect(await snapshot()).toEqual({
      bot: { needsYouCount: 1 },
      decisionCards: [{ status: "pending", conversationId: main }],
    });
    expect((await list()).map(({ id }) => id)).toEqual([main, kept.id]);
    // Its messages are gone with it: it is read as a conversation that the Bot does not have.
    const read = await owner(BOT_API_PATHS.conversation, { botId, conversationId: gone.id });
    expect(read.ok).toBe(false);
    await expect
      .poll(() => stream.events.filter((event) => event.kind === "conversation_deleted"))
      .toMatchObject([{ botId, conversationId: gone.id, bot: { needsYouCount: 1 } }]);
    // Its Task stays as it was, and so does the question it asked.
    expect(await tasks()).toEqual(before);
    // The other conversations keep what they hold, and the Bot answers in them.
    expect(await texts(main)).toEqual(mainBefore);
    expect((await texts(kept.id)).join("\n")).toContain("The amber plan is ready.");
    await sent(send(kept.id, "When does it start?"));
    await answer(5, "On Monday.");
    await expect.poll(async () => (await texts(kept.id)).join("\n")).toContain("On Monday.");
    expect(JSON.stringify(requests[5]!.body)).not.toContain("morning brief");

    // Deleted once more, it is only gone; and its ID takes no message.
    expect(await remove(gone.id)).toMatchObject({ deleted: false, bot: { needsYouCount: 1 } });
    expect((await send(gone.id, "Are you there?")).ok).toBe(false);
    expect(requests).toHaveLength(6);
  } finally {
    await stream.close();
    await close();
  }
});

test("deleting a conversation whose turn runs ends the turn, and a restart does not begin it again", async () => {
  const fixture = await reporter();
  const { env, requests, stateDirectory, botId } = fixture;
  let { daemon } = fixture;
  let calls = conversations(fixture);
  const stream = await followBot(stateDirectory, botId);
  let following = true;
  try {
    const side = calls.open("Weigh the brass scale");
    await calls.sent(side.response);
    await expect.poll(() => requests.length).toBe(1);
    // The Bot is in the middle of its answer.
    requests[0]!.reply.send("It weighs ");
    await expect.poll(() => stream.events.some((event) => event.kind === "part_delta")).toBe(true);
    // A message that waits behind the running turn goes with the conversation too.
    await calls.sent(calls.send(side.id, "And the copper one?"));

    expect(await calls.remove(side.id)).toMatchObject({ deleted: true });
    // The model call of the turn is given up.
    await expect.poll(() => requests[0]!.reply.disconnected()).toBe(true);
    expect((await calls.list()).map(({ id }) => id)).toEqual([calls.main]);
    const told = stream.events.map((event) => event.kind);
    const at = told.indexOf("conversation_deleted");
    expect(at).toBeGreaterThan(-1);
    // Nothing of the turn is told after its conversation went.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(
      stream.events
        .slice(at + 1)
        .filter((event) => "conversationId" in event && event.conversationId === side.id),
    ).toEqual([]);
    expect(JSON.stringify(await calls.texts(calls.main))).not.toContain("It weighs");

    // The Bot is free for its other conversations.
    await calls.sent(calls.send(calls.main, "What is violet?"));
    await calls.answer(1, "Violet is a color.");
    await expect
      .poll(async () => (await calls.texts(calls.main)).join("\n"))
      .toContain("Violet is a color.");

    following = false;
    await stream.close();
    await daemon.stop();
    daemon = runHostDaemon(env);
    const owner = await localOwnerFetch(stateDirectory, await daemon.origin);
    calls = conversations({ ...fixture, owner });
    await expect.poll(async () => (await owner(BOT_API_PATHS.list)).status).toBe(200);
    expect((await calls.list()).map(({ id }) => id)).toEqual([calls.main]);
    // Recovery finds no turn of the deleted conversation: the model is not asked again.
    await calls.sent(calls.send(calls.main, "And indigo?"));
    await calls.answer(2, "Indigo is darker.");
    await expect
      .poll(async () => (await calls.texts(calls.main)).join("\n"))
      .toContain("Indigo is darker.");
    expect(requests).toHaveLength(3);
    expect(requests.map(({ body }) => body.includes("brass scale"))).toEqual([true, false, false]);
  } finally {
    if (following) await stream.close();
    await fixture.close(daemon);
  }
});

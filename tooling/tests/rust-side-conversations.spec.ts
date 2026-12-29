import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  botConversationTranscriptSchema,
  listBotConversationsResponseSchema,
  sendBotMessageResponseSchema,
} from "../../contexts/bots/src/contract.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";
import { reporter } from "./rust-routines-fixture.ts";

type Reporter = Awaited<ReturnType<typeof reporter>>;

/** The calls of one Bot's owner that these specs make, each through the route of the product. */
function conversations({ owner, botId, bot, requests }: Reporter) {
  const send = (conversationId: string, text: string, more: object = {}) =>
    owner(BOT_API_PATHS.message, {
      botId,
      conversationId,
      text,
      operationId: crypto.randomUUID(),
      ...more,
    });
  const sent = async (response: Promise<Response>) =>
    sendBotMessageResponseSchema.parse(await (await response).json());
  const list = async () =>
    listBotConversationsResponseSchema.parse(
      await (await owner(BOT_API_PATHS.conversations, { botId })).json(),
    ).conversations;
  const transcript = async (conversationId: string) =>
    botConversationTranscriptSchema.parse(
      await (await owner(BOT_API_PATHS.conversation, { botId, conversationId })).json(),
    );
  const texts = async (conversationId: string) =>
    (await transcript(conversationId)).items.map((item) => JSON.stringify(item));
  /** Waits for the model call numbered `index` and answers it with `text`. */
  const answer = async (index: number, text: string) => {
    await expect.poll(() => requests.length).toBeGreaterThan(index);
    requests[index]!.reply.send(text);
    requests[index]!.reply.finish();
  };
  return {
    main: bot.ownerConversationId,
    /** Opens a Side conversation with its first message. The ID is made here, as a client makes it. */
    open: (text: string, more: object = {}) => {
      const id = `side_${crypto.randomUUID()}`;
      return { id, response: send(id, text, { opensConversation: true, ...more }) };
    },
    send,
    sent,
    list,
    transcript,
    texts,
    answer,
  };
}

test("a first message with a new ID opens a Side conversation, once however often it arrives", async () => {
  const fixture = await reporter();
  const { owner, botId, requests, close } = fixture;
  const { main, open, send, sent, list, texts, answer } = conversations(fixture);
  try {
    const operationId = crypto.randomUUID();
    const first = "Plan the amber launch\nfor the week after the audit";
    const side = open(first, { operationId });
    const created = await sent(side.response);
    expect(created).toMatchObject({ conversationId: side.id, steered: false });
    expect(created.userItem.conversationId).toBe(side.id);

    // The same message again is the same message, also when the client names another ID for it.
    const again = await sent(send(side.id, first, { opensConversation: true, operationId }));
    const elsewhere = await sent(
      send(`side_${crypto.randomUUID()}`, first, { opensConversation: true, operationId }),
    );
    for (const repeat of [again, elsewhere]) {
      expect(repeat.conversationId).toBe(side.id);
      expect(repeat.turnId).toBe(created.turnId);
      expect(repeat.userItem.id).toBe(created.userItem.id);
    }

    await answer(0, "The amber launch plan is ready.");
    await expect
      .poll(async () => (await texts(side.id)).join("\n"))
      .toContain("The amber launch plan is ready.");
    expect(requests).toHaveLength(1);
    expect(requests[0]!.body).toContain("Plan the amber launch");
    const items = (await conversations(fixture).transcript(side.id)).items;
    expect(items.map((item) => item.kind).filter((kind) => kind.endsWith("_message"))).toEqual([
      "user_message",
      "assistant_message",
    ]);
    expect((await texts(main)).join("\n")).not.toContain("amber");

    expect(await list()).toMatchObject([
      { id: main, scope: "main", title: "", titleSource: null, archivedAt: null },
      {
        id: side.id,
        scope: "side",
        title: "Plan the amber launch for the week after the audit",
        titleSource: "first_words",
        unread: true,
        archivedAt: null,
      },
    ]);

    // Only a first message creates a conversation: an unknown ID is refused without the flag, and
    // the ID of another Bot's conversation is refused with it.
    const unknown = await send(`side_${crypto.randomUUID()}`, "Is anyone here?");
    expect(unknown.ok).toBe(false);
    const other = z.object({ bot: z.object({ id: z.string() }) }).parse(
      await (
        await owner(BOT_API_PATHS.create, {
          name: "Reader",
          preset: "blank",
          avatar: { seed: 3, tone: 1 },
        })
      ).json(),
    );
    const taken = await owner(BOT_API_PATHS.message, {
      botId: other.bot.id,
      conversationId: side.id,
      text: "Mine now",
      operationId: crypto.randomUUID(),
      opensConversation: true,
    });
    expect(taken.ok).toBe(false);
    expect(await list()).toHaveLength(2);
    expect(requests).toHaveLength(1);
    expect(botId).not.toBe(other.bot.id);
  } finally {
    await close();
  }
});

test("Main and a Side conversation answer at the same time and neither hears the other", async () => {
  const fixture = await reporter();
  const { requests, close } = fixture;
  const { main, open, send, sent, texts, answer } = conversations(fixture);
  try {
    const mainTurn = await sent(send(main, "What is violet?"));
    await expect.poll(() => requests.length).toBe(1);

    // Main is still answering when the Side conversation starts its own turn.
    const side = open("Count the copper coins");
    const sideTurn = await sent(side.response);
    expect(sideTurn).toMatchObject({ steered: false });
    expect(sideTurn.turnId).not.toBe(mainTurn.turnId);
    await expect.poll(() => requests.length).toBe(2);
    expect(requests[1]!.body).toContain("Count the copper coins");
    expect(requests[1]!.body).not.toContain("violet");
    expect(requests[0]!.body).not.toContain("copper");

    // A message steers the turn of its own conversation and no other.
    expect(await sent(send(side.id, "Count the silver ones too"))).toMatchObject({
      steered: true,
      turnId: sideTurn.turnId,
    });
    expect(await sent(send(main, "And what is indigo?"))).toMatchObject({
      steered: true,
      turnId: mainTurn.turnId,
    });

    await answer(1, "Seven copper coins.");
    await expect.poll(() => requests.length).toBe(3);
    expect(requests[2]!.body).toContain("Count the silver ones too");
    expect(requests[2]!.body).not.toContain("indigo");
    await answer(2, "And four silver coins.");
    await expect
      .poll(async () => (await texts(side.id)).join("\n"))
      .toContain("And four silver coins.");

    await answer(0, "Violet is a color.");
    await expect.poll(() => requests.length).toBe(4);
    expect(requests[3]!.body).toContain("And what is indigo?");
    expect(requests[3]!.body).not.toContain("silver");
    await answer(3, "Indigo is a darker one.");
    await expect
      .poll(async () => (await texts(main)).join("\n"))
      .toContain("Indigo is a darker one.");

    // Each conversation keeps its own content, and the next turn of each sends only that.
    expect((await texts(main)).join("\n")).not.toContain("coins");
    expect((await texts(side.id)).join("\n")).not.toContain("Violet");
    expect((await sent(send(main, "Name a third color."))).steered).toBe(false);
    await expect.poll(() => requests.length).toBe(5);
    expect(requests[4]!.body).toContain("Indigo is a darker one.");
    expect(requests[4]!.body).not.toContain("coins");
    expect((await sent(send(side.id, "How many coins in all?"))).steered).toBe(false);
    await expect.poll(() => requests.length).toBe(6);
    expect(requests[5]!.body).toContain("And four silver coins.");
    expect(requests[5]!.body).not.toContain("Violet");
    expect(requests[5]!.body).not.toContain("Indigo");
    await answer(4, "Teal.");
    await answer(5, "Eleven.");
    await expect.poll(async () => (await texts(side.id)).join("\n")).toContain("Eleven.");
  } finally {
    await close();
  }
});

test("a Side conversation uses the prompt and tools of Main, and what it remembers reaches Main", async () => {
  const fixture = await reporter();
  const { requests, close } = fixture;
  const { main, open, send, sent, texts, answer } = conversations(fixture);
  try {
    await sent(send(main, "Good morning."));
    await answer(0, "Good morning to you.");
    await expect.poll(async () => (await texts(main)).join("\n")).toContain("Good morning to you.");

    const side = open("Remember that the owner prefers teal.");
    await sent(side.response);
    await expect.poll(() => requests.length).toBe(2);
    const toolNames = (body: string) =>
      z
        .object({ tools: z.array(z.object({ name: z.string() })) })
        .parse(JSON.parse(body))
        .tools.map((tool) => tool.name)
        .toSorted();
    const system = (body: string) =>
      JSON.stringify(z.object({ system: z.unknown() }).parse(JSON.parse(body)).system);
    expect(toolNames(requests[1]!.body)).toEqual(toolNames(requests[0]!.body));
    expect(system(requests[1]!.body)).toBe(system(requests[0]!.body));

    requests[1]!.reply.call("bot_update_memory", { entry: "The owner prefers teal." });
    await answer(2, "Noted.");
    await expect.poll(async () => (await texts(side.id)).join("\n")).toContain("Noted.");

    await sent(send(main, "Which color do I prefer?"));
    await expect.poll(() => requests.length).toBe(4);
    expect(requests[3]!.body).toContain("The owner prefers teal.");
    expect(requests[3]!.body).not.toContain("Remember that the owner prefers teal.");
    expect(requests[3]!.body).not.toContain("Noted.");
    await answer(3, "Teal.");
    await expect.poll(async () => (await texts(main)).join("\n")).toContain("Teal.");
  } finally {
    await close();
  }
});

test("the list puts Main first and the latest Side conversation next, each with its own unread", async () => {
  const fixture = await reporter();
  const { owner, botId, close } = fixture;
  const { main, open, send, sent, list, transcript, answer } = conversations(fixture);
  const bot = async () =>
    z
      .object({ bot: z.object({ unread: z.boolean() }) })
      .parse(await (await owner(BOT_API_PATHS.get, { botId })).json()).bot;
  const read = async (conversationId: string) => {
    const readSeq = (await transcript(conversationId)).items.at(-1)!.seq;
    expect((await owner(BOT_API_PATHS.markRead, { botId, conversationId, readSeq })).ok).toBe(true);
  };
  const answered = (conversationId: string, text: string) =>
    expect
      .poll(async () => JSON.stringify((await transcript(conversationId)).items))
      .toContain(text);
  try {
    const older = open("Older topic");
    await sent(older.response);
    await answer(0, "Older answer.");
    await answered(older.id, "Older answer.");
    const newer = open("Newer topic");
    await sent(newer.response);
    await answer(1, "Newer answer.");
    await answered(newer.id, "Newer answer.");

    expect((await list()).map(({ id, unread }) => ({ id, unread }))).toEqual([
      { id: main, unread: false },
      { id: newer.id, unread: true },
      { id: older.id, unread: true },
    ]);
    expect(await bot()).toEqual({ unread: true });

    // Reading one conversation leaves the other unread, and the Bot unread until both are read.
    await read(newer.id);
    expect((await list()).map(({ id, unread }) => ({ id, unread }))).toEqual([
      { id: main, unread: false },
      { id: newer.id, unread: false },
      { id: older.id, unread: true },
    ]);
    expect(await bot()).toEqual({ unread: true });
    await read(older.id);
    expect((await list()).every(({ unread }) => !unread)).toBe(true);
    expect(await bot()).toEqual({ unread: false });

    // A new message moves its conversation up.
    await sent(send(older.id, "One more thing"));
    await answer(2, "Of course.");
    await answered(older.id, "Of course.");
    expect((await list()).map(({ id, unread }) => ({ id, unread }))).toEqual([
      { id: main, unread: false },
      { id: older.id, unread: true },
      { id: newer.id, unread: false },
    ]);
  } finally {
    await close();
  }
});

test("Start fresh in a Side conversation leaves the context of Main", async () => {
  const fixture = await reporter();
  const { owner, botId, requests, close } = fixture;
  const { main, open, send, sent, texts, answer } = conversations(fixture);
  try {
    await sent(send(main, "The ledger is amber."));
    await answer(0, "Amber ledger noted.");
    await expect.poll(async () => (await texts(main)).join("\n")).toContain("Amber ledger noted.");
    const side = open("The kettle is copper.");
    await sent(side.response);
    await answer(1, "Copper kettle noted.");
    await expect
      .poll(async () => (await texts(side.id)).join("\n"))
      .toContain("Copper kettle noted.");

    const fresh = await owner(BOT_API_PATHS.startFresh, { botId, conversationId: side.id });
    expect(fresh.ok).toBe(true);

    await sent(send(side.id, "What do you know?"));
    await expect.poll(() => requests.length).toBe(3);
    expect(requests[2]!.body).not.toContain("Copper kettle noted.");
    expect(requests[2]!.body).not.toContain("Amber ledger noted.");
    await answer(2, "Nothing yet.");
    await sent(send(main, "What color is the ledger?"));
    await expect.poll(() => requests.length).toBe(4);
    expect(requests[3]!.body).toContain("Amber ledger noted.");
    expect(requests[3]!.body).not.toContain("kettle");
    await answer(3, "Amber.");
    // The messages of the Side conversation stay; only the model starts over.
    expect((await texts(side.id)).join("\n")).toContain("Copper kettle noted.");
  } finally {
    await close();
  }
});

test("a turn that fails in a Side conversation is tried again there", async () => {
  const fixture = await reporter();
  const { owner, botId, requests, model, close } = fixture;
  const { main, open, sent, transcript, answer } = conversations(fixture);
  const cards = async () =>
    z
      .object({
        decisionCards: z.array(
          z.object({
            id: z.string(),
            kind: z.string(),
            status: z.string(),
            version: z.number(),
            conversationId: z.string(),
          }),
        ),
      })
      .parse(await (await owner(BOT_API_PATHS.get, { botId })).json()).decisionCards;
  const kinds = async (conversationId: string) =>
    (await transcript(conversationId)).items.map((item) => item.kind);
  try {
    model.setFailureMode("model_unavailable");
    const side = open("Weigh the brass scale");
    await sent(side.response);
    await expect
      .poll(cards, { timeout: 15_000 })
      .toMatchObject([{ kind: "error", status: "pending", conversationId: side.id }]);
    // The card is in the conversation whose turn failed, and Main shows none.
    expect(await kinds(side.id)).toContain("decision_card");
    expect(await kinds(main)).not.toContain("decision_card");
    expect(requests).toHaveLength(0);

    model.setFailureMode("none");
    const [card] = await cards();
    const retried = await owner(BOT_API_PATHS.answerDecision, {
      botId,
      cardId: card!.id,
      expectedVersion: card!.version,
      answer: { decision: "retry" },
    });
    expect(await retried.json()).toMatchObject({ ok: true });
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0]!.body).toContain("Weigh the brass scale");
    await answer(0, "It weighs two pounds.");
    await expect
      .poll(async () => JSON.stringify((await transcript(side.id)).items))
      .toContain("It weighs two pounds.");
    expect(JSON.stringify((await transcript(main)).items)).not.toContain("brass");
    expect(await cards()).toMatchObject([{ status: "answered", conversationId: side.id }]);
  } finally {
    await close();
  }
});

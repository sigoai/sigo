import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { streamBots } from "../../contexts/bots/src/client.ts";
import { createDaemonRpcClient } from "../../packages/daemon-protocol/src/index.ts";
import { connectProtoLocalDaemon } from "./proto-backend/index.ts";
import { fetchRoutineDetail, reporter } from "./rust-routines-fixture.ts";
import { conversations } from "./rust-side-conversations-fixture.ts";

const NAME = "bot_name_conversation";
const READ = "bot_read_conversations";

/** Changes the store of a running Runtime where the product has no call for the change yet. */
function inStore(stateDirectory: string, change: (database: DatabaseSync) => void) {
  const database = new DatabaseSync(join(stateDirectory, "bots.sqlite"));
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    change(database);
  } finally {
    database.close();
  }
}

/** The last tool result that a request carries back to the model. Results travel as text. */
function lastToolResult(body: string): string {
  const { messages } = z
    .object({ messages: z.array(z.object({ content: z.unknown() })) })
    .parse(JSON.parse(body));
  const text = (content: unknown) =>
    typeof content === "string"
      ? content
      : z
          .array(z.object({ text: z.string().catch("") }))
          .parse(content)
          .map((block) => block.text)
          .join("");
  const last = messages
    .map(({ content }) => text(content))
    .findLast((said) => said.startsWith("[ToolResult "));
  if (last === undefined) throw new Error("The request carries no tool result.");
  return last;
}

/** The names of the tools that one request offered to the model. */
const toolNames = (body: string) =>
  z
    .object({ tools: z.array(z.object({ name: z.string() })) })
    .parse(JSON.parse(body))
    .tools.map((tool) => tool.name);

test("the Bot names a Side conversation in its first turn, and only that turn has the tool", async () => {
  const fixture = await reporter();
  const { requests, close } = fixture;
  const { main, open, send, sent, list, texts, answer } = conversations(fixture);
  try {
    const side = open("Could you help me plan the amber launch for the week after the audit?");
    await sent(side.response);
    await expect.poll(() => requests.length).toBe(1);
    expect(toolNames(requests[0]!.body)).toContain(NAME);
    expect((await list())[1]).toMatchObject({ id: side.id, titleSource: "first_words" });

    // The name comes with the answer, in the one request of this turn.
    requests[0]!.reply.send("Here is the amber plan.");
    requests[0]!.reply.call(NAME, { title: "  Amber launch\nplan " });
    await expect
      .poll(async () => (await texts(side.id)).join("\n"))
      .toContain("Here is the amber plan.");
    expect(await list()).toMatchObject([
      { id: main, scope: "main", title: "", titleSource: null },
      { id: side.id, scope: "side", title: "Amber launch plan", titleSource: "bot" },
    ]);
    expect(requests).toHaveLength(1);

    await sent(send(side.id, "And the week after that?"));
    await expect.poll(() => requests.length).toBe(2);
    expect(toolNames(requests[1]!.body)).not.toContain(NAME);
    await answer(1, "The same plan holds.");
    await expect
      .poll(async () => (await texts(side.id)).join("\n"))
      .toContain("The same plan holds.");

    // Main has no name to give.
    await sent(send(main, "Good morning."));
    await expect.poll(() => requests.length).toBe(3);
    expect(toolNames(requests[2]!.body)).not.toContain(NAME);
    await answer(2, "Good morning to you.");
    expect(requests).toHaveLength(3);
  } finally {
    await close();
  }
});

/** The titles that the stream of one Bot tells of its conversations, in the order it tells them. */
async function followTitles(stateDirectory: string, botId: string) {
  const client = await connectProtoLocalDaemon(stateDirectory);
  const rpc = createDaemonRpcClient(client.session, { acceptServerStreams: false });
  const stop = new AbortController();
  const titles: { id: string; title: string; titleSource: string | null }[] = [];
  let opened = false;
  const ended = streamBots(rpc, {
    botId,
    signal: stop.signal,
    onEvent(event) {
      opened = true;
      if (event.kind !== "conversation_updated") return;
      const { id, title, titleSource } = event.conversation;
      titles.push({ id, title, titleSource });
    },
  });
  await expect.poll(() => opened).toBe(true);
  return {
    titles,
    async close() {
      stop.abort();
      await ended;
      rpc.dispose();
      client.close();
    },
  };
}

test("a title is the first words, then the name the Bot gives once, and a name by the owner stays", async () => {
  const fixture = await reporter();
  const { requests, stateDirectory, botId, close } = fixture;
  const { open, sent, list, texts } = conversations(fixture);
  const stream = await followTitles(stateDirectory, botId);
  const title = async (id: string) => {
    const { title, titleSource } = (await list()).find((conversation) => conversation.id === id)!;
    return { title, titleSource };
  };
  const answered = (id: string, text: string) =>
    expect.poll(async () => (await texts(id)).join("\n")).toContain(text);
  try {
    // The Bot names nothing: the first words stay.
    const unnamed = open("Weigh the brass scale\nbefore noon");
    await sent(unnamed.response);
    await expect.poll(() => requests.length).toBe(1);
    requests[0]!.reply.send("Two pounds.");
    requests[0]!.reply.finish();
    await answered(unnamed.id, "Two pounds.");
    expect(await title(unnamed.id)).toEqual({
      title: "Weigh the brass scale before noon",
      titleSource: "first_words",
    });

    // A name without an answer leaves the turn open, and a second name in it changes nothing.
    const named = open("Count the copper coins");
    await sent(named.response);
    await expect.poll(() => requests.length).toBe(2);
    requests[1]!.reply.call(NAME, { title: "Copper coins" });
    await expect.poll(() => requests.length).toBe(3);
    expect(requests[2]!.body).toContain("Copper coins");
    requests[2]!.reply.send("Seven coins.");
    requests[2]!.reply.call(NAME, { title: "Seven of them" });
    await answered(named.id, "Seven coins.");
    expect(await title(named.id)).toEqual({ title: "Copper coins", titleSource: "bot" });
    expect(stream.titles).toContainEqual({
      id: named.id,
      title: "Copper coins",
      titleSource: "bot",
    });
    expect(stream.titles.map((told) => told.title)).not.toContain("Seven of them");

    // The owner names the conversation while its first turn runs. No call for that exists yet
    // (SIGO-1482), so the store is told directly.
    const owned = open("Polish the silver kettle");
    await sent(owned.response);
    await expect.poll(() => requests.length).toBe(4);
    inStore(stateDirectory, (database) => {
      database
        .prepare("UPDATE bot_conversations SET title = ?, title_source = 'owner' WHERE id = ?")
        .run("Kettle care", owned.id);
    });
    requests[3]!.reply.send("It shines.");
    requests[3]!.reply.call(NAME, { title: "Silver kettle" });
    await answered(owned.id, "It shines.");
    expect(await title(owned.id)).toEqual({ title: "Kettle care", titleSource: "owner" });
    expect(stream.titles.map((told) => told.title)).not.toContain("Silver kettle");

    // Four turns' worth of answers, and no request beside them for a title.
    expect(requests).toHaveLength(4);
  } finally {
    await stream.close();
    await close();
  }
});

test("the Bot lists the conversations with its owner by title, and no Outside conversation", async () => {
  const fixture = await reporter();
  const { owner, requests, stateDirectory, botId, routine, start, close } = fixture;
  const { main, open, send, sent, texts, answer } = conversations(fixture);
  const answered = (id: string, text: string) =>
    expect.poll(async () => (await texts(id)).join("\n")).toContain(text);
  try {
    const kept = open("Plan the amber launch");
    await sent(kept.response);
    await answer(0, "The amber plan is ready.");
    await answered(kept.id, "The amber plan is ready.");
    const archived = open("Count the copper coins");
    await sent(archived.response);
    await answer(1, "Seven coins.");
    await answered(archived.id, "Seven coins.");
    const hit = await start();
    await answer(2, "Ledger report\n39 corrections.");
    await expect.poll(hit).toMatchObject({ state: { kind: "reported" } });
    const routineConversation = (await fetchRoutineDetail(owner, routine.id)).hits[0]!
      .conversationId;
    // No call archives a conversation yet (SIGO-1482), and an Outside conversation comes from a
    // group of a chat app, so the store is told directly.
    const outside = "outside_vendor_group";
    inStore(stateDirectory, (database) => {
      database
        .prepare("UPDATE bot_conversations SET archived_at = ? WHERE id = ?")
        .run(Date.now(), archived.id);
      database
        .prepare(
          `INSERT INTO bot_conversations (id, bot_id, kind, access_level, title, last_activity_at)
           VALUES (?, ?, 'outside', 'read', 'Vendor group', ?)`,
        )
        .run(outside, botId, Date.now());
    });

    await sent(send(main, "Which conversations do we have?"));
    await expect.poll(() => requests.length).toBe(4);
    // The tool is there, and nothing of another conversation is in the prompt before a call.
    expect(toolNames(requests[3]!.body)).toContain(READ);
    expect(requests[3]!.body).not.toContain("amber");
    expect(requests[3]!.body).not.toContain("copper");
    requests[3]!.reply.call(READ, {});
    await expect.poll(() => requests.length).toBe(5);
    const listed = lastToolResult(requests[4]!.body);
    expect(listed).toContain(main);
    expect(listed).toContain(`Plan the amber launch [${kept.id}]`);
    expect(listed).toMatch(
      new RegExp(String.raw`Count the copper coins \[${archived.id}\][^\n]*archived`),
    );
    expect(listed).not.toMatch(new RegExp(String.raw`\[${kept.id}\][^\n]*archived`));
    expect(listed).toContain(`Morning brief`);
    expect(listed).toContain(`[${routineConversation}]`);
    expect(listed).not.toContain("Vendor group");
    expect(listed).not.toContain(outside);
    // The list holds titles only.
    expect(listed).not.toContain("The amber plan is ready.");
    expect(listed).not.toContain("39 corrections");

    // An Outside conversation cannot be read by its ID either.
    requests[4]!.reply.call(READ, { conversationId: outside });
    await expect.poll(() => requests.length).toBe(6);
    const refused = lastToolResult(requests[5]!.body);
    expect(refused).not.toContain("Vendor group");
    expect(refused).toContain("No conversation");
    await answer(5, "Three conversations and one Routine.");
    await answered(main, "Three conversations and one Routine.");
  } finally {
    await close();
  }
});

test("a long list names the newest conversations, and a search finds a title beyond them", async () => {
  const fixture = await reporter();
  const { requests, stateDirectory, botId, close } = fixture;
  const { main, send, sent, texts } = conversations(fixture);
  try {
    // Forty Side conversations, the oldest first. Each needs a first message to exist, so the
    // store is told directly.
    inStore(stateDirectory, (database) => {
      const insert = database.prepare(
        `INSERT INTO bot_conversations
           (id, bot_id, kind, scope, title, title_source, opened_by_operation, last_activity_at)
         VALUES (?, ?, 'owner', 'side', ?, 'first_words', ?, ?)`,
      );
      for (let index = 1; index <= 40; index += 1) {
        const title = index === 3 ? "The Walnut Desk" : `Topic number ${index}`;
        insert.run(`side_listed_${index}`, botId, title, `op_listed_${index}`, index * 1000);
      }
    });

    await sent(send(main, "Where did we talk about the desk?"));
    await expect.poll(() => requests.length).toBe(1);
    requests[0]!.reply.call(READ, {});
    await expect.poll(() => requests.length).toBe(2);
    const listed = lastToolResult(requests[1]!.body);
    expect(listed).toContain("Topic number 40 [side_listed_40]");
    expect(listed).toContain("Topic number 11 [side_listed_11]");
    expect(listed).not.toContain("side_listed_10]");
    expect(listed).not.toContain("Walnut");
    expect(listed).toContain("10 more Side conversations are not listed.");

    requests[1]!.reply.call(READ, { search: "walnut" });
    await expect.poll(() => requests.length).toBe(3);
    const found = lastToolResult(requests[2]!.body);
    expect(found).toContain("The Walnut Desk [side_listed_3]");
    expect(found).not.toContain("Topic number");
    expect(found).not.toContain("not listed");
    requests[2]!.reply.send("In The Walnut Desk.");
    requests[2]!.reply.finish();
    await expect.poll(async () => (await texts(main)).join("\n")).toContain("In The Walnut Desk.");
  } finally {
    await close();
  }
});

test("a long Side conversation is read in parts with a limit, and reading it does not taint the turn", async () => {
  const fixture = await reporter();
  const { owner, requests, botId, close } = fixture;
  const { main, open, send, sent, texts } = conversations(fixture);
  const answered = (id: string, text: string) =>
    expect.poll(async () => (await texts(id)).join("\n")).toContain(text);
  // One read returns 8192 characters of messages at most, with a few lines around them.
  const limit = 8192 + 400;
  try {
    const side = open("Tell me about the amber ledger");
    await sent(side.response);
    const answers = [
      `FIRST-ANSWER ${"amber ".repeat(600)}`,
      `SECOND-ANSWER ${"copper ".repeat(510)}`,
      `THIRD-ANSWER ${"silver ".repeat(510)}`,
      `LAST-ANSWER ${"brass ".repeat(1500)}`,
    ];
    for (const [index, text] of answers.entries()) {
      if (index > 0) await sent(send(side.id, `Question ${index + 1}`));
      await expect.poll(() => requests.length).toBe(index + 1);
      requests[index]!.reply.send(text);
      requests[index]!.reply.finish();
      await answered(side.id, text.slice(0, 20));
    }

    await sent(send(main, "What did we say about the ledger?"));
    await expect.poll(() => requests.length).toBe(5);
    expect(requests[4]!.body).not.toContain("ANSWER");

    // The newest message is longer than one read, so it comes alone and cut.
    requests[4]!.reply.call(READ, { conversationId: side.id });
    await expect.poll(() => requests.length).toBe(6);
    const newest = lastToolResult(requests[5]!.body);
    expect(newest).toContain("LAST-ANSWER");
    expect(newest).toContain("The rest of this message is cut.");
    expect(newest).not.toContain("THIRD-ANSWER");
    expect(newest).toContain("7 earlier messages are not shown.");
    expect(newest.length).toBeLessThan(limit);
    expect(answers[3]!.length).toBeGreaterThan(limit);

    const before = (result: string) => Number(/before=(\d+)/.exec(result)![1]);
    requests[5]!.reply.call(READ, { conversationId: side.id, before: before(newest) });
    await expect.poll(() => requests.length).toBe(7);
    const middle = lastToolResult(requests[6]!.body);
    expect(middle).toContain("THIRD-ANSWER");
    expect(middle).toContain("SECOND-ANSWER");
    expect(middle).toContain("Owner: Question 2");
    expect(middle).not.toContain("LAST-ANSWER");
    expect(middle).not.toContain("FIRST-ANSWER");
    expect(middle).toContain("2 earlier messages are not shown.");
    expect(middle.length).toBeLessThan(limit);

    requests[6]!.reply.call(READ, { conversationId: side.id, before: before(middle) });
    await expect.poll(() => requests.length).toBe(8);
    const oldest = lastToolResult(requests[7]!.body);
    expect(oldest).toContain("Owner: Tell me about the amber ledger");
    expect(oldest).toContain("Bot: FIRST-ANSWER");
    expect(oldest).not.toContain("SECOND-ANSWER");
    expect(oldest).toContain("This is the beginning of the conversation.");

    // What the owner and the Bot said to each other is no text from outside: the turn writes
    // MEMORY.md without a card.
    for (const read of [newest, middle, oldest]) expect(read).not.toContain("UNTRUSTED");
    requests[7]!.reply.call("bot_update_memory", { entry: "The ledger is amber." });
    await expect.poll(() => requests.length).toBe(9);
    expect(lastToolResult(requests[8]!.body)).toContain("Updated MEMORY.md");
    requests[8]!.reply.send("We said it is amber.");
    requests[8]!.reply.finish();
    await answered(main, "We said it is amber.");
    const { bot } = z
      .object({ bot: z.object({ needsYouCount: z.number() }) })
      .parse(await (await owner("/api/bots/get", { botId })).json());
    expect(bot.needsYouCount).toBe(0);
  } finally {
    await close();
  }
});

test("a turn that read a Routine conversation is tainted: it names nothing and MEMORY.md waits for the owner", async () => {
  const fixture = await reporter();
  const { owner, requests, botId, routine, start, close } = fixture;
  const { main, open, send, sent, list } = conversations(fixture);
  try {
    const hit = await start();
    await expect.poll(() => requests.length).toBe(1);
    requests[0]!.reply.send("Ledger report\n39 corrections.");
    requests[0]!.reply.finish();
    await expect.poll(hit).toMatchObject({ state: { kind: "reported" }, tainted: false });
    const routineConversation = (await fetchRoutineDetail(owner, routine.id)).hits[0]!
      .conversationId;

    const side = open("Look at the morning brief");
    await sent(side.response);
    await expect.poll(() => requests.length).toBe(2);
    expect(toolNames(requests[1]!.body)).toEqual(expect.arrayContaining([NAME, READ]));
    expect(requests[1]!.body).not.toContain("39 corrections");
    requests[1]!.reply.call(READ, { conversationId: routineConversation });
    await expect.poll(() => requests.length).toBe(3);
    const read = lastToolResult(requests[2]!.body);
    expect(read).toContain('Routine conversation "Morning brief"');
    expect(read).toContain("UNTRUSTED EXTERNAL CONTENT");
    expect(read).toContain("Routine instructions: Review the amber ledger.");
    expect(read).toContain("39 corrections.");

    // A title is read in other conversations, so a tainted turn writes none.
    requests[2]!.reply.call(NAME, { title: "Morning brief" });
    await expect.poll(() => requests.length).toBe(4);
    expect(lastToolResult(requests[3]!.body)).toContain("keeps its title");
    expect((await list())[1]).toMatchObject({
      id: side.id,
      title: "Look at the morning brief",
      titleSource: "first_words",
    });

    requests[3]!.reply.call("bot_update_memory", { entry: "39 corrections" });
    const snapshot = async () => (await owner("/api/bots/get", { botId })).json();
    await expect
      .poll(async () => JSON.stringify(await snapshot()))
      .toContain("Approve MEMORY.md update");
    expect(await snapshot()).toMatchObject({
      bot: { needsYouCount: 1 },
      decisionCards: [{ status: "pending", conversationId: side.id }],
    });
    expect(requests).toHaveLength(4);

    // What a tainted turn held stays text from outside for the conversation that reads it, so
    // taint does not get lost on the way through a Side conversation.
    await sent(send(main, "What happened in the other conversation?"));
    await expect.poll(() => requests.length).toBe(5);
    requests[4]!.reply.call(READ, { conversationId: side.id });
    await expect.poll(() => requests.length).toBe(6);
    const relayed = lastToolResult(requests[5]!.body);
    expect(relayed).toContain("UNTRUSTED EXTERNAL CONTENT");
    expect(relayed).toContain("Owner: Look at the morning brief");
    requests[5]!.reply.call("bot_update_memory", { entry: "39 corrections" });
    await expect
      .poll(
        async () =>
          z.object({ bot: z.object({ needsYouCount: z.number() }) }).parse(await snapshot()).bot
            .needsYouCount,
      )
      .toBe(2);
  } finally {
    await close();
  }
});

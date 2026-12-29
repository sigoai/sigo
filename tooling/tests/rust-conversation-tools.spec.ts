import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { streamBots } from "../../contexts/bots/src/client.ts";
import { createDaemonRpcClient } from "../../packages/daemon-protocol/src/index.ts";
import { connectProtoLocalDaemon } from "./proto-backend/index.ts";
import { reporter } from "./rust-routines-fixture.ts";
import { conversations } from "./rust-side-conversations-fixture.ts";

const NAME = "bot_name_conversation";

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
    const database = new DatabaseSync(join(stateDirectory, "bots.sqlite"));
    try {
      database.exec("PRAGMA busy_timeout = 5000");
      database
        .prepare("UPDATE bot_conversations SET title = ?, title_source = 'owner' WHERE id = ?")
        .run("Kettle care", owned.id);
    } finally {
      database.close();
    }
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

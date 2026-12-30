import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect } from "@playwright/test";
import { z } from "zod";

import { streamBots } from "../../contexts/bots/src/client.ts";
import {
  archiveBotConversationResponseSchema,
  botConversationSummarySchema,
  botConversationTranscriptSchema,
  deleteBotConversationResponseSchema,
  listBotConversationsResponseSchema,
  sendBotMessageResponseSchema,
  type BotStreamEvent,
} from "../../contexts/bots/src/contract.ts";
import { createDaemonRpcClient } from "../../packages/daemon-protocol/src/index.ts";
import { connectProtoLocalDaemon } from "./proto-backend/index.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";
import type { reporter } from "./rust-routines-fixture.ts";

type Reporter = Awaited<ReturnType<typeof reporter>>;

/** Changes the store of a running Runtime where the product has no call for the change. */
export function inStore(stateDirectory: string, change: (database: DatabaseSync) => void) {
  const database = new DatabaseSync(join(stateDirectory, "bots.sqlite"));
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    change(database);
  } finally {
    database.close();
  }
}

/** The calls of one Bot's owner that these specs make, each through the route of the product. */
export function conversations({ owner, botId, bot, requests }: Reporter) {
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
  const rename = async (conversationId: string, title: string) =>
    z
      .object({ conversation: botConversationSummarySchema })
      .parse(
        await (
          await owner(BOT_API_PATHS.renameConversation, { botId, conversationId, title })
        ).json(),
      ).conversation;
  const archive = async (conversationId: string) =>
    archiveBotConversationResponseSchema.parse(
      await (await owner(BOT_API_PATHS.archiveConversation, { botId, conversationId })).json(),
    );
  const remove = async (conversationId: string) =>
    deleteBotConversationResponseSchema.parse(
      await (await owner(BOT_API_PATHS.deleteConversation, { botId, conversationId })).json(),
    );
  return {
    main: bot.ownerConversationId,
    rename,
    archive,
    /** Deletes the conversation. */
    remove,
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

/** What the stream of one Bot tells, in the order it tells it. */
export async function followBot(stateDirectory: string, botId: string) {
  const client = await connectProtoLocalDaemon(stateDirectory);
  const rpc = createDaemonRpcClient(client.session, { acceptServerStreams: false });
  const stop = new AbortController();
  const events: BotStreamEvent[] = [];
  const ended = streamBots(rpc, {
    botId,
    signal: stop.signal,
    onEvent(event) {
      events.push(event);
    },
  });
  await expect.poll(() => events.length).toBeGreaterThan(0);
  return {
    events,
    async close() {
      stop.abort();
      await ended;
      rpc.dispose();
      client.close();
    },
  };
}

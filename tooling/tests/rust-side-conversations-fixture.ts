import { expect } from "@playwright/test";

import {
  botConversationTranscriptSchema,
  listBotConversationsResponseSchema,
  sendBotMessageResponseSchema,
} from "../../contexts/bots/src/contract.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";
import type { reporter } from "./rust-routines-fixture.ts";

type Reporter = Awaited<ReturnType<typeof reporter>>;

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

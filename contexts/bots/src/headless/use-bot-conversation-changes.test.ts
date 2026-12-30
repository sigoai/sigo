import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { expect, test } from "vitest";

import { botConversationChangeProblem } from "./use-bot-conversation-changes.ts";

test("a conversation that another device deleted is told in the words of the computer", () => {
  const sentence =
    "This conversation was deleted. Write in the Main conversation or start a new one.";
  const refused = new DaemonRpcError(
    StatusCode.NOT_FOUND,
    DOMAIN_CODES.BOT_CONVERSATION_NOT_FOUND,
    sentence,
  );
  expect(botConversationChangeProblem(refused)).toBe(sentence);
});

import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { expect, test } from "vitest";

import { botConversationFailure } from "./bot-conversation-failure.ts";

test("a computer that answers without its Bots is told from one that does not answer", () => {
  expect(botConversationFailure(false, new Error("the link broke"))).toMatchObject({
    kind: "connection",
  });
  const drift = new DaemonRpcError(
    StatusCode.FAILED_PRECONDITION,
    DOMAIN_CODES.STORE_MIGRATION_DRIFT,
    "drift",
  );
  expect(botConversationFailure(false, drift)).toMatchObject({
    kind: "unavailable",
    problem: "needsFix",
    title: "Bots unavailable",
    retryable: true,
  });
});

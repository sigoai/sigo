import { InboxRequestStatus } from "@sigo/daemon-protocol";
import { createFakeRpcClient, type FakeRpcCall } from "@sigo/daemon-protocol/testing";
import { expect, test } from "vitest";

import { sendAnswer } from "./inbox-calls.ts";

const answer = {
  request: {
    reference: { environmentId: "mac", coreId: "core", terminalId: "t1" },
    createdAt: 1,
    turn: 2,
    blockedAt: 3,
  },
  question: "question A",
  input: { kind: "key", key: "1" },
} as const;
const connection = Symbol("connection");

/** A computer that says the request is current and takes every answer. */
function computer() {
  const calls: FakeRpcCall[] = [];
  const rpc = createFakeRpcClient((call) => {
    calls.push(call);
    return call.method === "PreviewInbox"
      ? { status: InboxRequestStatus.CURRENT, tail: [] }
      : { status: InboxRequestStatus.SENT };
  });
  return { rpc, calls, methods: () => calls.map(({ method }) => method) };
}

test("the question that was on screen is checked, then answered by name", async () => {
  const { rpc, calls, methods } = computer();
  await expect(
    sendAnswer(
      rpc,
      answer,
      async () => "question A",
      () => connection,
    ),
  ).resolves.toBeUndefined();
  expect(methods()).toEqual(["PreviewInbox", "ReplyInbox"]);
  expect(calls[1]?.input).toMatchObject({ question: "question A" });
});

test("a held answer never reaches another question of the same request", async () => {
  const { rpc, methods } = computer();
  await expect(
    sendAnswer(
      rpc,
      answer,
      async () => "question B",
      () => connection,
    ),
  ).resolves.toBe("Not sent. The agent asks something else now. Read the question again.");
  expect(methods()).toEqual(["PreviewInbox"]);
});

test("a question that cannot be read again is not answered", async () => {
  const { rpc, methods } = computer();
  await expect(
    sendAnswer(
      rpc,
      answer,
      async () => undefined,
      () => connection,
    ),
  ).resolves.toBe("Not sent. The question could not be read again. Check the terminal.");
  expect(methods()).toEqual(["PreviewInbox"]);
});

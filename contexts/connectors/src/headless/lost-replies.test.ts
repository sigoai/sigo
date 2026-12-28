import {
  DaemonRpcError,
  DOMAIN_CODES,
  EnvironmentRequestUnsent,
  StatusCode,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { expect, test } from "vitest";

import type { ListConnectorsResponse } from "../contract.ts";
import { openGrantChange } from "./grant-changes.ts";
import { ChangeUnconfirmed, completeSignIn, saveGrant } from "./lost-replies.ts";

const linear = (status: string) => ({
  id: "conn_lin",
  environmentId: "env",
  connectorId: "linear",
  kind: "catalog",
  displayName: "Payments",
  externalAccountId: "Payments",
  externalAccountLabel: "Payments",
  scopes: [],
  status,
  updatedAt: 1,
});
const list = (status: string, level: string) => ({
  environmentId: "env",
  catalog: [],
  connections: [linear(status)],
  grants: [{ botId: "iris", connectionId: "conn_lin", level, updatedAt: 1 }],
});
const LOST = new Error("The channel closed.");
const USED = new DaemonRpcError(
  StatusCode.FAILED_PRECONDITION,
  DOMAIN_CODES.INVALID_OAUTH_STATE,
  "This sign-in has ended.",
);

/** Answers the calls of each method in turn; an error rejects its call. */
function computer(replies: Record<string, unknown[]>) {
  const sent: string[] = [];
  const rpc = createFakeRpcClient(({ method }) => {
    sent.push(method);
    const reply = replies[method]?.shift();
    if (reply === undefined) throw new Error(`Unexpected ${method}`);
    if (reply instanceof Error) throw reply;
    return reply;
  });
  return { rpc, sent };
}

const OFF = { botId: "iris", connectionId: "conn_lin", level: "off" } as const;
const ANSWER = { state: "random.part", code: "one-time" };
const RECONNECT = { reconnectConnectionId: "conn_lin" };

test("a grant whose reply got lost is saved when the list shows it", async () => {
  const { rpc } = computer({
    SetConnectionGrant: [LOST],
    ListConnectors: [list("active", "off")],
  });
  await expect(saveGrant(rpc, OFF)).resolves.toBeUndefined();
});

test("a grant that the list does not show failed, and one without a list is unconfirmed", async () => {
  const shown = computer({ SetConnectionGrant: [LOST], ListConnectors: [list("active", "read")] });
  await expect(saveGrant(shown.rpc, OFF)).rejects.toBe(LOST);
  const away = computer({ SetConnectionGrant: [LOST], ListConnectors: [LOST] });
  await expect(saveGrant(away.rpc, OFF)).rejects.toBeInstanceOf(ChangeUnconfirmed);
  const unsent = computer({ SetConnectionGrant: [new EnvironmentRequestUnsent()] });
  await expect(saveGrant(unsent.rpc, OFF)).rejects.toBeInstanceOf(EnvironmentRequestUnsent);
});

test("the answer of a sign-in is sent again after a dead channel", async () => {
  const { rpc, sent } = computer({
    CompleteConnectorOAuth: [LOST, { connection: linear("active") }],
  });
  await expect(completeSignIn(rpc, RECONNECT, ANSWER)).resolves.toMatchObject({ id: "conn_lin" });
  expect(sent).toEqual(["CompleteConnectorOAuth", "CompleteConnectorOAuth"]);
});

test("a used sign-in after a lost reply worked when the list shows it, and is unconfirmed otherwise", async () => {
  const saved = computer({
    CompleteConnectorOAuth: [LOST, USED],
    ListConnectors: [list("active", "read")],
  });
  await expect(completeSignIn(saved.rpc, RECONNECT, ANSWER)).resolves.toMatchObject({
    status: "active",
  });
  const open = computer({
    CompleteConnectorOAuth: [LOST, USED],
    ListConnectors: [list("reauth_required", "read")],
  });
  await expect(completeSignIn(open.rpc, RECONNECT, ANSWER)).rejects.toBeInstanceOf(
    ChangeUnconfirmed,
  );
});

test("a refusal of the computer is not repeated", async () => {
  const { rpc, sent } = computer({ CompleteConnectorOAuth: [USED] });
  await expect(completeSignIn(rpc, RECONNECT, ANSWER)).rejects.toBe(USED);
  expect(sent).toHaveLength(1);
});

test("changes that fail one after the other go back to what the computer confirmed", () => {
  const queryClient = createTestQueryClient();
  const key = ["list"];
  const level = () =>
    queryClient
      .getQueryData<ListConnectorsResponse>(key)
      ?.grants.find(({ connectionId }) => connectionId === "conn_lin")?.level;
  queryClient.setQueryData(key, list("active", "write"));
  const first = openGrantChange(queryClient, key, { ...OFF, level: "read" });
  const second = openGrantChange(queryClient, key, OFF);
  expect(level()).toBe("off");
  expect(first(false)).toBe(false);
  expect(level()).toBe("off");
  expect(second(false)).toBe(true);
  expect(level()).toBe("write");
});

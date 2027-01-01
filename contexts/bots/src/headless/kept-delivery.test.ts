import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createTestQueryClient } from "@sigo/state/testing";
import { expect, test } from "vitest";

import type { OutgoingMessage } from "../contract.ts";
import { createBotComputer } from "../testing/bot-computer.ts";
import { bot } from "../testing/iris.ts";
import { setBotCatalog } from "./bot-cache.ts";
import { deliverKept } from "./kept-delivery.ts";

const message = (operationId: string): OutgoingMessage => ({
  operationId,
  conversationId: bot.id,
  opensConversation: false,
  text: operationId,
  attachments: [],
  afterSeq: 0,
  wantedAt: Date.now(),
  progress: { state: "waiting" },
});

/** Two computers of one person, and the messages that this device keeps for the Bot on each of them. */
function setup() {
  const cache = createTestQueryClient();
  const at = (environmentId: string) => {
    const computer = createBotComputer({ ...bot, environmentId });
    const outgoing = computer.target.outgoing(bot.id);
    return {
      computer,
      outgoing,
      left: () => outgoing.store.getState().messages.map(({ operationId }) => operationId),
      sent: () => computer.asked("SendBotMessage").map((input) => input["operationId"]),
      kept: (online: boolean) => ({
        target: computer.target,
        online,
        bots: () => (outgoing.store.getState().messages.length > 0 ? [bot.id] : []),
      }),
      /** What the computer itself says that it has. */
      lists: (has: boolean) =>
        setBotCatalog(cache, environmentId, {
          environmentId,
          revision: 1,
          bots: has ? [{ ...bot, environmentId }] : [],
          source: "live",
          queuedCount: 0,
          quotaExhausted: false,
        }),
      loses() {
        const gone = new DaemonRpcError(StatusCode.NOT_FOUND, DOMAIN_CODES.BOT_NOT_FOUND, "gone");
        computer.failing.set("SendBotMessage", gone);
      },
    };
  };
  return { cache, mac: at("mac"), studio: at("studio") };
}

test("what is kept goes to every computer that is online, also when nobody looks at its Bot", async () => {
  const { cache, mac, studio } = setup();
  mac.outgoing.add(message("one"));
  studio.outgoing.add(message("two"));
  await deliverKept(cache, [mac.kept(true), studio.kept(false)]);
  expect(mac.sent()).toEqual(["one"]);
  expect(studio.computer.calls).toEqual([]);
  expect(studio.left()).toEqual(["two"]);
});

test("the messages to a Bot that moved go with it", async () => {
  const { cache, mac, studio } = setup();
  mac.outgoing.add(message("one"));
  mac.outgoing.add(message("two"));
  mac.outgoing.cancel("two");
  mac.loses();
  studio.lists(true);
  const computers = [mac.kept(true), studio.kept(true)];
  await deliverKept(cache, computers);
  expect(mac.left()).toEqual([]);
  expect(studio.left()).toEqual(["one"]);
  await deliverKept(cache, computers);
  expect(studio.sent()).toEqual(["one"]);
});

test("messages to a Bot that is gone stay until every computer said that it does not have it", async () => {
  const { cache, mac, studio } = setup();
  mac.outgoing.add(message("one"));
  mac.loses();
  const computers = [mac.kept(true), studio.kept(false)];
  await deliverKept(cache, computers);
  expect(mac.left()).toEqual(["one"]);
  studio.lists(false);
  await deliverKept(cache, computers);
  expect(mac.left()).toEqual([]);
});

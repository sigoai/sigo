import type { OutgoingMessage } from "@sigo/bots/contract";
import { createAccessScopeCoordinator } from "@sigo/state/react";
import { expect, it, vi } from "vitest";

import { createBotOutgoingStorage } from "../storage/bot-outgoing-storage.ts";
import { createBotOutgoing } from "./bot-outgoing.ts";

vi.mock("expo-sqlite/kv-store", () => ({ default: {} }));

const SERVICE = "https://relay.example";
const message: OutgoingMessage = {
  operationId: "op",
  conversationId: "iris",
  opensConversation: false,
  text: "退款怎么算?",
  attachments: [],
  afterSeq: 0,
  progress: { state: "not_sent", why: "refused" },
};

function phone() {
  const disk = new Map<string, string>();
  const storage = createBotOutgoingStorage({
    getAllKeys: () => [...disk.keys()],
    getItem: (key) => disk.get(key) ?? null,
    setItem: (key, value) => void disk.set(key, value),
    removeItem: (key) => void disk.delete(key),
  });
  const access = createAccessScopeCoordinator(async (scope) => storage.erase(scope));
  /** The app starts: nothing but the disk is left from before. */
  const start = () => {
    const outgoing = createBotOutgoing(storage);
    outgoing.bindAccess(access);
    return outgoing;
  };
  return { disk, access, start };
}

it("has a message again after the app was closed", () => {
  const { start } = phone();
  start().of(SERVICE, "env-mac", "iris").add(message);
  const again = start();
  expect(again.of(`${SERVICE}/`, "env-mac", "iris").store.getState()).toEqual([message]);
  expect(again.of(SERVICE, "env-mac", "nova").store.getState()).toEqual([]);
});

it("forgets the messages to a revoked computer, and all of them with the account", async () => {
  const { disk, access, start } = phone();
  const outgoing = start();
  const mac = outgoing.of(SERVICE, "env-mac", "iris");
  const studio = outgoing.of(SERVICE, "env-studio", "iris");
  mac.add(message);
  studio.add(message);
  await access.clearEnvironment({ origin: SERVICE, environmentId: "env-mac" });
  expect(mac.store.getState()).toEqual([]);
  expect(studio.store.getState()).toEqual([message]);
  expect(disk.size).toBe(1);

  await access.clearService(SERVICE);
  expect(studio.store.getState()).toEqual([]);
  // A page that is still drawn keeps nothing on the phone.
  studio.add(message);
  outgoing.of(SERVICE, "env-studio", "iris").add(message);
  expect(disk.size).toBe(0);
});

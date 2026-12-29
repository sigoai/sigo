import { createAccessScopeCoordinator } from "@sigo/state/react";
import { expect, test } from "vitest";

import { createBotPictureTrays } from "./bot-picture-trays.ts";

const place = {
  serviceOrigin: "https://sigo.example",
  environmentId: "mac",
  botId: "iris",
  conversationId: "iris",
};
const picture = {
  uri: "file:///a.png",
  name: "a.png",
  mediaType: "image/png",
  read: async () => new Uint8Array(1),
};

function threeTrays() {
  const trays = createBotPictureTrays();
  const access = createAccessScopeCoordinator(async () => undefined);
  trays.bindAccess(access);
  const all = [
    trays.of(place),
    trays.of({ ...place, conversationId: "routine" }),
    trays.of({ ...place, environmentId: "mini" }),
  ];
  for (const tray of all) tray.add([picture]);
  return { trays, access, counts: () => all.map((tray) => tray.pictures.getState().length) };
}

test("each conversation keeps its own pictures, also when its page is left", () => {
  const { trays, counts } = threeTrays();
  expect(trays.of({ ...place, serviceOrigin: "https://sigo.example/" })).toBe(trays.of(place));
  trays.of(place).clear();
  expect(counts()).toEqual([0, 1, 1]);
});

test("pictures go with the Bot, and with the access to its computer or the account", async () => {
  const bot = threeTrays();
  bot.trays.forgetBot(place);
  expect(bot.counts()).toEqual([0, 0, 1]);

  const computer = threeTrays();
  await computer.access.clearEnvironment({
    origin: place.serviceOrigin,
    environmentId: place.environmentId,
  });
  expect(computer.counts()).toEqual([0, 0, 1]);
  await computer.access.clearService(place.serviceOrigin);
  expect(computer.counts()).toEqual([0, 0, 0]);
});

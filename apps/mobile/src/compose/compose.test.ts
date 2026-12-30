import type { ChatTerminal } from "@sigo/conversations/client";
import { createStore } from "@sigo/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ComputerRead } from "../inbox/computer-spaces-store.ts";
import type { AccountSpace } from "../inbox/space-list.ts";
import { composePlaces, defaultPlace } from "./compose-places.ts";
import { sendFirstMessage } from "./send-first-message.ts";

vi.mock("react-native-quick-base64", () => ({ toByteArray: () => new Uint8Array([1]) }));

describe("where a new agent starts", () => {
  const read = (loading = false) =>
    ({ loading, directory: { cores: [{ coreId: "core" }] } }) as unknown as ComputerRead;
  const space = (environmentId: string, spaceId: string) =>
    ({
      key: `${environmentId}/${spaceId}`,
      name: spaceId,
      index: 0,
      environmentId,
      space: { coreId: "core", spaceId },
    }) as unknown as AccountSpace;
  const computers = [
    { id: "vps", name: "vps", online: false },
    { id: "mac", name: "MacBook", online: true },
    { id: "new", name: "Studio", online: true },
  ];
  const places = composePlaces(computers, [space("vps", "relay"), space("mac", "sigo")], {
    vps: read(),
    mac: read(),
    new: read(),
  });

  it("offers a first Space on a computer that has none, once it is known that it has none", () => {
    expect(places.map(({ name, computer }) => [name, computer])).toEqual([
      ["relay", "vps"],
      ["sigo", "MacBook"],
      ["New Space", "Studio"],
    ]);
    expect(composePlaces(computers, [], { new: read(true) })).toEqual([]);
  });

  it("takes the Space in front, then the one of last time, then the first that can be reached", () => {
    expect(defaultPlace(places, "vps/relay", "mac/sigo")?.key).toBe("vps/relay");
    expect(defaultPlace(places, undefined, "vps/relay")?.key).toBe("vps/relay");
    expect(defaultPlace(places, "gone", null)?.key).toBe("mac/sigo");
  });
});

describe("the first message", () => {
  const target = {} as never;
  function setup(refusal?: string) {
    const store = createStore<{ connection: string; state?: { mayType: boolean } }>(() => ({
      connection: "connecting",
    }));
    let draft = "";
    const drafts = {
      get: () => draft,
      set: (_target: never, _view: string, text: string) => void (draft = text),
      clear: () => void (draft = ""),
    };
    const chat = {
      store,
      watch: () => vi.fn(),
      send: vi.fn(async () => refusal),
      putImage: vi.fn(async () => ({ path: "/tmp/a.png" })),
    };
    const sent = sendFirstMessage({
      chat: chat as unknown as ChatTerminal,
      drafts,
      target,
      text: "Fix the test",
      pictures: [],
    });
    return { store, drafts, chat, sent };
  }
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("stands in the field until the agent listens, and is sent once", async () => {
    const { store, drafts, chat, sent } = setup();
    expect(drafts.get()).toBe("Fix the test");
    expect(chat.send).not.toHaveBeenCalled();
    store.setState({ connection: "live", state: { mayType: true } });
    await sent;
    expect(chat.send).toHaveBeenCalledExactlyOnceWith({ text: "Fix the test", images: [] });
    expect(drafts.get()).toBe("");
  });

  it("stays in the field when the agent never listens, or does not take it", async () => {
    const silent = setup();
    await vi.advanceTimersByTimeAsync(120_000);
    await silent.sent;
    expect(silent.chat.send).not.toHaveBeenCalled();
    expect(silent.drafts.get()).toBe("Fix the test");

    const refused = setup("closed");
    refused.store.setState({ connection: "live", state: { mayType: true } });
    await refused.sent;
    expect(refused.drafts.get()).toBe("Fix the test");
  });

  it("leaves the field alone once the person changed it there", async () => {
    const { store, drafts, chat, sent } = setup();
    drafts.set(target, "chat", "Something else");
    store.setState({ connection: "live", state: { mayType: true } });
    await sent;
    expect(chat.send).not.toHaveBeenCalled();
    expect(drafts.get()).toBe("Something else");
  });
});

import type { ChatSnapshot, ChatTerminal } from "@sigo/conversations/client";
import { ChatRefusalCode, ChatRefusalSchema, createProto } from "@sigo/daemon-protocol";
import { createStore } from "@sigo/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chatPictureTray } from "../chat-picture-trays.ts";
import { chatSnapshot, STATUSES } from "../dev/gallery/chat-states.ts";
import type { ComputerRead } from "../inbox/computer-spaces-store.ts";
import type { AccountSpace } from "../inbox/space-list.ts";
import type { PickedPicture } from "../picture-sources.ts";
import { createTerminalDraftStore } from "../terminal-drafts.ts";
import { composePlaces, defaultPlace } from "./compose-places.ts";
import { sendFirstMessage } from "./send-first-message.ts";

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
  const target = {
    serviceOrigin: "https://chat.test",
    environmentId: "env",
    reference: { environmentId: "env", coreId: "core", terminalId: "t1" },
  };
  function setup(refusal?: string, pictures: readonly PickedPicture[] = [], signal?: AbortSignal) {
    const store = createStore<ChatSnapshot>(() =>
      chatSnapshot({}, { connection: "waiting", state: undefined }),
    );
    const drafts = createTerminalDraftStore();
    const chat = {
      store,
      watch: vi.fn(() => vi.fn()),
      send: vi.fn(async () =>
        refusal ? createProto(ChatRefusalSchema, { text: refusal }) : undefined,
      ),
      putImage: vi.fn<Pick<ChatTerminal, "putImage">["putImage"]>(async () => ({
        path: "/tmp/a.png",
      })),
      setNotSent: vi.fn(),
    };
    const say = vi.fn();
    const sent = sendFirstMessage({
      chat,
      agentName: "Claude Code",
      say,
      drafts,
      target,
      text: "Fix the test",
      pictures,
      signal,
    });
    return { store, drafts, draft: () => drafts.get(target, "chat"), chat, sent, say };
  }
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("stands in the field until the agent listens, and is sent once", async () => {
    const { store, draft, chat, sent } = setup();
    expect(draft()).toBe("Fix the test");
    expect(chat.send).not.toHaveBeenCalled();
    store.setState(chatSnapshot());
    await sent;
    expect(chat.send).toHaveBeenCalledExactlyOnceWith({ text: "Fix the test", images: [] });
    expect(draft()).toBe("");
  });

  it("waits past a missing agent and a sign-in panel even when typing is allowed", async () => {
    const { store, chat, sent, draft } = setup();
    for (const status of [STATUSES.noAgent, STATUSES.signIn]) {
      store.setState(chatSnapshot({ status }));
      await vi.advanceTimersByTimeAsync(1);
      expect(chat.send).not.toHaveBeenCalled();
      expect(draft()).toBe("Fix the test");
    }
    store.setState(chatSnapshot({ status: STATUSES.notStarted }));
    await sent;
    expect(chat.send).toHaveBeenCalledOnce();
  });

  it("reads and saves a picture only once the new terminal takes messages", async () => {
    const bytes = new Uint8Array([1]);
    const read = vi.fn(async () => bytes);
    const { store, chat, sent } = setup(undefined, [
      { uri: "photo", name: "a.png", mediaType: "image/png", read },
    ]);
    expect(read).not.toHaveBeenCalled();
    store.setState(chatSnapshot());
    await sent;
    expect(chat.putImage).toHaveBeenCalledExactlyOnceWith(bytes, "image/png");
    expect(chat.send).toHaveBeenCalledExactlyOnceWith({
      text: "Fix the test",
      images: ["/tmp/a.png"],
    });
  });

  it("keeps the words and the picture when the picture cannot be read, and says so", async () => {
    const picture = {
      uri: "photo",
      name: "a.png",
      mediaType: "image/png" as const,
      read: vi.fn().mockRejectedValue(new Error("Missing photo")),
    };
    const { store, draft, chat, sent, say } = setup(undefined, [picture]);
    store.setState(chatSnapshot());
    await sent;
    expect(chat.send).not.toHaveBeenCalled();
    expect(draft()).toBe("Fix the test");
    expect(say).toHaveBeenCalledExactlyOnceWith("Not sent. The picture could not be read.");
    expect(chatPictureTray(chat).items.getState()).toMatchObject([{ picked: { name: "a.png" } }]);
  });

  it("saves a picture again when the connection was lost meanwhile", async () => {
    const read = async () => new Uint8Array([1]);
    const { store, chat, sent, say } = setup(undefined, [
      { uri: "photo", name: "a.png", mediaType: "image/png", read },
    ]);
    chat.putImage.mockImplementationOnce(async () => {
      store.setState({ connection: "waiting" });
      return {
        refusal: createProto(ChatRefusalSchema, { code: ChatRefusalCode.NOT_CONFIRMED }),
      };
    });
    store.setState(chatSnapshot());
    await vi.advanceTimersByTimeAsync(200_000);
    expect(chat.send).not.toHaveBeenCalled();
    store.setState(chatSnapshot());
    await sent;
    expect(chat.putImage).toHaveBeenCalledTimes(2);
    expect(chat.send).toHaveBeenCalledExactlyOnceWith({
      text: "Fix the test",
      images: ["/tmp/a.png"],
    });
    expect(say).not.toHaveBeenCalled();
  });

  it("keeps the message if the agent opens a panel during an upload", async () => {
    const { store, draft, chat, sent } = setup(undefined, [
      {
        uri: "photo",
        name: "a.png",
        mediaType: "image/png",
        read: async () => new Uint8Array([1]),
      },
    ]);
    chat.putImage.mockImplementationOnce(async () => {
      store.setState(chatSnapshot({ status: STATUSES.panel }));
      return { path: "/tmp/a.png" };
    });
    store.setState(chatSnapshot());
    await sent;
    expect(chat.send).not.toHaveBeenCalled();
    expect(draft()).toBe("Fix the test");
  });

  it("stays in the field when the agent never listens, or does not take it", async () => {
    const silent = setup();
    silent.store.setState(chatSnapshot({ status: STATUSES.noAgent }));
    await vi.advanceTimersByTimeAsync(120_000);
    await silent.sent;
    expect(silent.chat.send).not.toHaveBeenCalled();
    expect(silent.draft()).toBe("Fix the test");
    const text = "Not sent. Claude Code was not ready for it.";
    expect(silent.say).toHaveBeenCalledExactlyOnceWith(text);
    expect(silent.chat.setNotSent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: ChatRefusalCode.NOT_SENT, text }),
    );

    const refused = setup("closed");
    refused.store.setState(chatSnapshot());
    await refused.sent;
    expect(refused.draft()).toBe("Fix the test");
    expect(refused.say).toHaveBeenCalledExactlyOnceWith("closed");
  });

  it("still goes when the phone had no connection for longer than an agent takes to start", async () => {
    const { store, chat, sent, say } = setup();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    store.setState(chatSnapshot());
    await sent;
    expect(chat.send).toHaveBeenCalledOnce();
    expect(say).not.toHaveBeenCalled();
  });

  it("keeps the draft and never retries a send that was interrupted", async () => {
    const { store, draft, chat, sent } = setup();
    chat.send.mockRejectedValueOnce(new Error("Disconnected"));
    store.setState(chatSnapshot());
    await sent;
    store.setState(chatSnapshot());
    expect(chat.send).toHaveBeenCalledOnce();
    expect(draft()).toBe("Fix the test");
  });

  it("returns the first message ahead of a new draft after a delayed refusal", async () => {
    const { store, drafts, chat, sent } = setup();
    const reply = Promise.withResolvers<Awaited<ReturnType<typeof chat.send>>>();
    chat.send.mockReturnValueOnce(reply.promise);
    store.setState(chatSnapshot());
    await vi.advanceTimersByTimeAsync(1);
    expect(chat.send).toHaveBeenCalledOnce();
    drafts.set(target, "chat", "Next steps");
    reply.resolve(createProto(ChatRefusalSchema, { text: "closed" }));
    await sent;
    expect(drafts.get(target, "chat")).toBe("Fix the test\nNext steps");
  });

  it("releases the watch immediately when access ends while the agent is starting", async () => {
    const controller = new AbortController();
    const { chat, sent } = setup(undefined, [], controller.signal);
    controller.abort();
    await Promise.resolve();
    await Promise.resolve();
    expect(chat.watch.mock.results[0]?.value).toHaveBeenCalledOnce();
    await sent;
    expect(chat.send).not.toHaveBeenCalled();
  });

  it("a refusal after access ended cannot restore the old account's message", async () => {
    const controller = new AbortController();
    const { store, drafts, chat, sent } = setup(undefined, [], controller.signal);
    const reply = Promise.withResolvers<Awaited<ReturnType<typeof chat.send>>>();
    chat.send.mockReturnValueOnce(reply.promise);
    store.setState(chatSnapshot());
    await vi.advanceTimersByTimeAsync(1);
    expect(chat.send).toHaveBeenCalledOnce();
    controller.abort();
    drafts.set(target, "chat", "New message");
    reply.resolve(createProto(ChatRefusalSchema, { text: "closed" }));
    await sent;
    expect(drafts.get(target, "chat")).toBe("New message");
  });

  it("leaves the field alone once the person changed it there", async () => {
    const { store, drafts, draft, chat, sent, say } = setup();
    drafts.set(target, "chat", "Something else");
    store.setState(chatSnapshot());
    await sent;
    expect(chat.send).not.toHaveBeenCalled();
    expect(draft()).toBe("Something else");
    expect(say).not.toHaveBeenCalled();
  });
});

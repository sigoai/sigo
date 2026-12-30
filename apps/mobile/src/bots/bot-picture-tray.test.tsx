import { createBotConversationStore } from "@sigo/bots/client";
import { NEW_BOT_CONVERSATION } from "@sigo/bots/contract";
import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";

import { PageStack } from "../page-header/page-stack.tsx";
import { botDrafts } from "../terminal-drafts.ts";
import {
  botConversation,
  botRoutes,
  native,
  questionCard,
  sampleBot,
  type FakeConversation,
} from "../test/bot-chat.tsx";
import { byTestID, press, render, shows, textOf } from "../test/chat-harness.ts";
import { disk } from "../test/expo-files.ts";

vi.mock("react-native", async () => (await import("../test/bot-chat.tsx")).reactNativeMock());
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-svg", async () => (await import("../test/bot-chat.tsx")).svgMock());
vi.mock("react-native-safe-area-context", async () =>
  (await import("../test/bot-chat.tsx")).safeAreaMock(),
);
vi.mock("@expo/dom-webview", () => ({ DomWebView: "DomWebView" }));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone", kind: "phone" }),
}));
vi.mock("../ui/infra/flash-list/FlashList.ts", async () =>
  (await import("../test/bot-chat.tsx")).flashListMock(),
);
vi.mock("../ui/patterns/menu/Menu.tsx", () => ({ Menu: "Menu" }));
vi.mock("../ui/index.ts", async () => ({
  ...(await (await import("../test/bot-chat.tsx")).uiMock()),
  Sheet: () => null,
}));
vi.mock("./bot-home.tsx", () => ({ BotHome: "BotHome" }));
vi.mock("./use-discovery-refresh.ts", () => ({
  useDiscoveryRefreshOnForeground: () => undefined,
}));
vi.mock("./bot-lend-cards.tsx", () => ({
  BotLendCards: () => null,
  useBotLend: () => ({ proposal: undefined }),
}));
vi.mock("./connectors/use-connector-cards.tsx", () => ({
  useConnectorCards: () => ({ render: () => null, sheet: null }),
}));
vi.mock("./bot-model-section.tsx", () => ({
  useCodingPlanSignIn: () => ({ pending: false, start: vi.fn() }),
}));

const conversation = vi.hoisted(() => ({ current: undefined as unknown as FakeConversation }));
const live = createBotConversationStore("iris");
vi.mock("./use-bot-conversation.ts", () => ({
  useBotConversation: () => ({ ...conversation.current, liveConversation: live }),
}));

const { BotChatScreen } = await import("./bot-chat-screen.tsx");
const { botPictureTrays } = await import("./bot-picture-trays.ts");

const service = new URL("https://relay.example");
const place = { serviceOrigin: service.origin, environmentId: "env-mac", botId: "iris" };
const NOT_ADDED = new DaemonRpcError(StatusCode.UNAVAILABLE, "", "cut off");

let leave = () => undefined as void;

afterEach(async () => {
  leave();
  await settled();
  botDrafts.clearAll();
  botPictureTrays.forgetBot(place);
  disk.clear();
  vi.clearAllMocks();
});

const attachment = (id: string, kind: "image" | "file" = "image") => ({
  attachment: {
    id,
    name: `${id}.png`,
    mediaType: "image/png",
    size: 1,
    kind: { case: kind, value: kind === "image" ? { width: 1, height: 1 } : {} },
    bytes: { case: "kept", value: {} },
  },
});
/** The chat with Iris on a computer where `put` answers each upload by its name. */
function open({
  put = (name) => attachment(name),
  sees = true,
  aside,
  ...first
}: Parameters<typeof botConversation>[0] & {
  readonly put?: (name: string) => unknown;
  readonly sees?: boolean;
  /** Another conversation than Main, and whether it is there already. */
  readonly aside?: { readonly id: string; readonly open: Partial<FakeConversation> };
} = {}) {
  const waitsIn: unknown[] = [];
  const uploads: string[] = [];
  const removed: string[] = [];
  const rpc = createFakeRpcClient(({ method, input }) => {
    // A request of the protocol, read as the test needs it.
    const target = input["target"] as {
      value: { name: string; attachmentId: string; conversationId: string };
    };
    if (method === "PutBotAttachment") waitsIn.push(target.value.conversationId);
    if (method === "PutBotAttachment") {
      const name = target.value.name.replace(".png", "");
      uploads.push(name);
      return put(name);
    }
    if (method === "RemoveBotAttachment") {
      removed.push(target.value.attachmentId);
      return { attachments: [] };
    }
    if (method === "GetOverview")
      return { environmentId: "env-mac", credentials: [], botSeesImages: sees };
    return new Promise(() => undefined);
  });
  const base = botConversation();
  conversation.current = botConversation({
    ...first,
    ...aside?.open,
    target: { ...base.target, rpc },
  });
  const queries = createTestQueryClient();
  const page = (online: boolean) => (
    <QueryClientProvider client={queries}>
      <PageStack screenId="bot-iris" header={{ title: "Bot" }}>
        <BotChatScreen
          service={service}
          environmentId="env-mac"
          environmentName="Mac mini"
          online={online}
          botId="iris"
          active
          now={3000}
          routes={botRoutes()}
          conversation={aside?.id}
          onOpenTerminal={vi.fn()}
        />
      </PageStack>
    </QueryClientProvider>
  );
  const show = (online = true) => render(page(online));
  let root = show(first.readOnlySource !== "snapshot");
  leave = () => act(() => root.unmount());
  const field = () => byTestID(root, "chat-field-input").props;
  return {
    uploads,
    waitsIn,
    removed,
    said: vi.mocked(conversation.current.sendMessage),
    field,
    canSend: () => !byTestID(root, "chat-field-send").props.disabled,
    note: () => (shows(root, "bot-picture-note") ? textOf(byTestID(root, "bot-picture-note")) : ""),
    tiles: () =>
      root.container
        .queryAll(({ props }) => props.testID === "bot-picture-tile")
        .map((tile) => textOf(tile)),
    /** The system places a tile this far from the start of the row. */
    place: (label: string, x: number) =>
      act(() => {
        const tile = root.container
          .queryAll(({ props }) => props.testID === "bot-picture-tile")
          .find((each) => textOf(each).startsWith(label));
        tile?.props.onLayout({ nativeEvent: { layout: { x } } });
      }),
    text: () => textOf(root.container),
    press: (label: string) => press(root, label),
    type: (text: string) => act(() => void field().onChangeText(text)),
    online: (online: boolean) => act(() => root.render(page(online))),
    leave: () => leave(),
    comeBack: () => (root = show()),
    home: () => root.container.queryAll(({ type }) => type === "BotHome")[0]?.props,
    /** From the files of the phone; `size` is what the system says. */
    async choose(...files: readonly { readonly name: string; readonly size: number }[]) {
      const assets = files.map(({ name, size }) => {
        disk.set(`file:///${name}`, new Uint8Array(1));
        return { uri: `file:///${name}`, name, size, mimeType: "text/plain", lastModified: 0 };
      });
      vi.mocked(DocumentPicker.getDocumentAsync).mockResolvedValueOnce({
        canceled: false,
        assets,
      });
      native.ask.mockImplementationOnce(({ options }, chosen) =>
        chosen(options.indexOf("Choose a file")),
      );
      await press(root, "Add a picture or file");
      await settled();
    },
    /** From the photo library; `size` is what the system says. */
    async add(...pictures: readonly (string | { readonly name: string; readonly size: number })[]) {
      const assets = pictures.map((each) => {
        const { name, size } = typeof each === "string" ? { name: each, size: 1 } : each;
        disk.set(`file:///${name}.png`, new Uint8Array(1));
        return {
          uri: `file:///${name}.png`,
          fileName: `${name}.png`,
          mimeType: "image/png",
          fileSize: size,
        };
      });
      vi.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
        canceled: false,
        assets,
      } as never);
      native.ask.mockImplementationOnce((_, chosen) => chosen(0));
      await press(root, "Add a picture or file");
      await settled();
    },
  };
}

/** The computer has answered whatever it could. */
const settled = () => act(async () => void (await new Promise((done) => setTimeout(done, 5))));

/** An upload that the test ends. */
function slow() {
  let end: ((answer: unknown) => void) | undefined;
  const answer = new Promise((resolve) => (end = resolve));
  return {
    answer,
    async end(with_: unknown) {
      end?.(with_);
      await settled();
    },
  };
}

const operationId: unknown = expect.any(String);

test("a picture uploads at once and goes without words", async () => {
  const chat = open();
  expect(chat.canSend()).toBe(false);
  await chat.add("pay");
  expect(chat.uploads).toEqual(["pay"]);
  expect(chat.canSend()).toBe(true);
  await chat.press("Send");
  await settled();
  expect(chat.said).toHaveBeenCalledExactlyOnceWith({
    text: "",
    attachmentIds: ["pay"],
    operationId,
  });
  expect(chat.tiles()).toEqual([]);
});

test("a picture waits in the conversation of its page, and for a new one in Main", async () => {
  const side = open({ aside: { id: "side_a", open: {} } });
  await side.add("side");
  expect(side.waitsIn).toEqual(["side_a"]);
  expect(side.tiles()).toHaveLength(1);
  side.leave();
  const fresh = open({ aside: { id: NEW_BOT_CONVERSATION, open: {} } });
  expect(fresh.tiles()).toEqual([]);
  await fresh.add("fresh");
  expect(fresh.waitsIn).toEqual([sampleBot().ownerConversationId]);
  expect(fresh.tiles()).toHaveLength(1);
  fresh.leave();
  // Main shows neither.
  expect(open().tiles()).toEqual([]);
});

test("one that was not added says so in its own place, and the words and the others go", async () => {
  const chat = open({
    put: (name) => (name === "log" ? Promise.reject(NOT_ADDED) : attachment(name)),
  });
  await chat.add("pay", "log");
  expect(chat.tiles()).toEqual(["", "Not added.Try again"]);
  await chat.press("Try again with log.png");
  await settled();
  expect(chat.uploads).toEqual(["pay", "log", "log"]);
  chat.type("Can you look?");
  await chat.press("Send");
  await settled();
  expect(chat.said).toHaveBeenCalledExactlyOnceWith({
    text: "Can you look?",
    attachmentIds: ["pay"],
    operationId,
  });
  expect(chat.field().value).toBe("");
  expect(chat.tiles()).toEqual(["Not added.Try again"]);
  await chat.press("Remove log.png");
  expect(chat.tiles()).toEqual([]);
  expect(chat.canSend()).toBe(false);
});

test("a file stands with its name and size, and goes without words", async () => {
  const log = slow();
  const chat = open({ put: () => log.answer, sees: false });
  await chat.choose({ name: "app.log", size: 84 * 1024 });
  expect(chat.tiles()).toEqual(["app.log84 KB"]);
  expect(chat.note()).toBe("Uploading 1 file");
  await log.end(attachment("log", "file"));
  expect(chat.note()).toBe("");
  // That a model cannot see says nothing about a file.
  expect(chat.text()).not.toContain("cannot see");
  await chat.press("Send");
  await settled();
  expect(chat.said).toHaveBeenCalledExactlyOnceWith({
    text: "",
    attachmentIds: ["log"],
    operationId,
  });
});

test("a file has the limits of a picture, and says why in its own place", async () => {
  const chat = open({
    put: (name) => (name === "app.log" ? Promise.reject(NOT_ADDED) : attachment(name, "file")),
  });
  await chat.choose(
    { name: "trace.zip", size: 20 * 1024 * 1024 + 1 },
    ...Array.from({ length: 9 }, (_, index) => ({ name: `${index}.txt`, size: 1 })),
    { name: "eleventh.txt", size: 1 },
  );
  expect(chat.uploads).toHaveLength(9);
  expect(chat.tiles()).toHaveLength(10);
  expect(chat.tiles()[0]).toBe("This is over 20 MB. Choose a smaller one.");
  expect(chat.note()).toBe("A message takes up to 10 attachments.");
  await chat.press("Remove trace.zip");
  await chat.choose({ name: "app.log", size: 1 });
  expect(chat.tiles().at(-1)).toBe("Not added.Try again");
  await chat.press("Try again with app.log");
  await settled();
  expect(chat.uploads.filter((name) => name === "app.log")).toHaveLength(2);
});

test("the row comes to rest on a file that was not added, although it is as wide as before", async () => {
  const log = slow();
  const chat = open({ put: (name) => (name === "a.txt" ? attachment(name, "file") : log.answer) });
  await chat.choose({ name: "a.txt", size: 1 }, { name: "app.log", size: 1 });
  chat.place("app.log", 272);
  expect(native.scrollTo).not.toHaveBeenCalled();
  await log.end(Promise.reject(NOT_ADDED));
  expect(native.scrollTo).toHaveBeenLastCalledWith({ x: 258 });
});

test("a file that is only called a picture stands as a file once the computer has read it", async () => {
  const chat = open({ put: (name) => attachment(name, "file"), sees: false });
  await chat.add({ name: "fake", size: 2048 });
  expect(chat.tiles()).toEqual(["fake.png2 KB"]);
  expect(chat.text()).not.toContain("cannot see");
});

test("one that is taken out is deleted on the computer", async () => {
  const chat = open();
  await chat.add("pay", "log");
  await chat.press("Remove pay.png");
  expect(chat.removed).toEqual(["pay"]);
  await chat.press("Send");
  await settled();
  expect(chat.said).toHaveBeenCalledExactlyOnceWith({
    text: "",
    attachmentIds: ["log"],
    operationId,
  });
});

test("says that one is over 20 MB or that the computer is full, beside it", async () => {
  const chat = open({
    put: () =>
      Promise.reject(
        new DaemonRpcError(
          StatusCode.FAILED_PRECONDITION,
          DOMAIN_CODES.ATTACHMENT_NO_ROOM,
          "No room",
        ),
      ),
  });
  await chat.add({ name: "large", size: 20 * 1024 * 1024 + 1 }, "log");
  expect(chat.uploads).toEqual(["log"]);
  expect(chat.tiles()).toEqual([
    "This is over 20 MB. Choose a smaller one.",
    "Mac mini is out of space.Try again",
  ]);
  expect(chat.canSend()).toBe(false);
});

test("a message takes ten, and says so under them", async () => {
  const chat = open();
  await chat.add(...Array.from({ length: 11 }, (_, index) => `p${index}`));
  expect(chat.tiles()).toHaveLength(10);
  expect(chat.note()).toBe("A message takes up to 10 attachments.");
  await chat.press("Send");
  await settled();
  expect(chat.note()).toBe("");
});

test("Send can be pressed while one uploads, and the words wait with it", async () => {
  const log = slow();
  const chat = open({ put: (name) => (name === "log" ? log.answer : attachment(name)) });
  await chat.add("pay", "log");
  expect(chat.note()).toBe("Uploading 1 image");
  chat.type("Can you look?");
  await chat.press("Send");
  expect(chat.note()).toBe("Uploading 1 image. It is sent when that is done.");
  expect(chat.field()).toMatchObject({ value: "Can you look?", editable: false });
  expect(chat.canSend()).toBe(false);
  expect(chat.said).not.toHaveBeenCalled();
  await log.end(attachment("log"));
  expect(chat.said).toHaveBeenCalledExactlyOnceWith({
    text: "Can you look?",
    attachmentIds: ["pay", "log"],
    operationId,
  });
  expect(chat.field()).toMatchObject({ value: "", editable: true });
});

test("a message that waits goes also after the person left the page", async () => {
  const pay = slow();
  const chat = open({ put: () => pay.answer });
  await chat.add("pay");
  chat.type("Can you look?");
  await chat.press("Send");
  chat.leave();
  await pay.end(attachment("pay"));
  expect(chat.said).toHaveBeenCalledExactlyOnceWith({
    text: "Can you look?",
    attachmentIds: ["pay"],
    operationId,
  });
  chat.comeBack();
  expect(chat.field().value).toBe("");
  expect(chat.tiles()).toEqual([]);
});

test("while the computer is offline the words and the pictures stay, and upload when it is back", async () => {
  const chat = open();
  chat.online(false);
  await chat.add("pay");
  chat.type("Can you look?");
  expect(chat.uploads).toEqual([]);
  expect(chat.tiles()).toEqual([""]);
  expect(chat.note()).toBe("");
  expect(chat.canSend()).toBe(false);
  chat.leave();
  chat.comeBack();
  await settled();
  expect(chat.field().value).toBe("Can you look?");
  expect(chat.uploads).toEqual(["pay"]);
  expect(chat.canSend()).toBe(true);
});

test("a message that was not sent comes back whole, and uploads again what the computer has lost", async () => {
  const sendMessage = vi
    .fn(async () => undefined)
    .mockRejectedValueOnce(new Error("Offline"))
    .mockRejectedValueOnce(
      new DaemonRpcError(StatusCode.NOT_FOUND, DOMAIN_CODES.ATTACHMENT_NOT_FOUND, "Gone"),
    );
  const chat = open({ sendMessage });
  await chat.add("pay");
  chat.type("Can you look?");
  await chat.press("Send");
  await settled();
  expect(chat.field().value).toBe("Can you look?");
  expect(chat.tiles()).toHaveLength(1);
  expect(chat.uploads).toEqual(["pay"]);
  await chat.press("Send");
  await settled();
  expect(chat.text()).toContain("Not sent. Try again.");
  expect(chat.uploads).toEqual(["pay", "pay"]);
  await chat.press("Send");
  await settled();
  expect(sendMessage).toHaveBeenCalledTimes(3);
  expect(chat.tiles()).toEqual([]);
});

test("an answer takes no pictures: they wait for the next message", async () => {
  const chat = open({ state: { decisionCards: [questionCard("q1")] } });
  await chat.add("pay");
  expect(chat.note()).toBe(
    "Attachments do not go with an answer. They wait for your next message.",
  );
  expect(chat.canSend()).toBe(false);
  chat.type("Only Safari");
  await chat.press("Send");
  await settled();
  expect(chat.said).not.toHaveBeenCalled();
  expect(chat.field().value).toBe("");
  expect(chat.tiles()).toHaveLength(1);
});

test("says before sending that the model cannot see images, with the way to another model", async () => {
  const chat = open({ sees: false });
  expect(chat.text()).not.toContain("cannot see");
  await chat.add("pay");
  expect(chat.text()).toContain("Iris\u2019s model cannot see images.");
  await chat.press("Change model");
  expect(chat.home()).toMatchObject({ home: { view: { page: "model" } } });
  expect(chat.canSend()).toBe(true);
});

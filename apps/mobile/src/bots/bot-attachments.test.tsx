import { createBotConversationStore } from "@sigo/bots/client";
import type { BotAttachment, BotConversationItem, SkippedAttachment } from "@sigo/bots/contract";
import type { BotActionTarget } from "@sigo/bots/headless";
import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import * as MediaLibrary from "expo-media-library";
import { shareAsync } from "expo-sharing";
import { act } from "react";
import { Platform } from "react-native";
import type { Root } from "test-renderer";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { press, render, textOf } from "../test/chat-harness.ts";
import { chooseFolder, disk } from "../test/expo-files.ts";
import { noLocalTasks } from "../test/no-local-tasks.ts";
import type { ConfirmDestructiveRequest } from "../ui/infra/confirm-destructive/useConfirmDestructive.ts";
import { fileName } from "./attachment-files.ts";
import { BotAttachmentsProvider } from "./bot-attachments.tsx";
import { BotChatTimeline } from "./bot-chat-timeline.tsx";
import { BotOwnerMessage } from "./bot-owner-message.tsx";

vi.mock("react-native", async () => ({
  ...(await import("../test/bot-chat.tsx")).reactNativeMock(),
  BackHandler: { addEventListener: () => ({ remove() {} }) },
}));
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-svg", async () => (await import("../test/bot-chat.tsx")).svgMock());
vi.mock("react-native-safe-area-context", async () =>
  (await import("../test/bot-chat.tsx")).safeAreaMock(),
);
vi.mock("react-native-screens", () => ({ ScreenStackItem: "ScreenStackItem" }));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone", kind: "phone" }),
}));
vi.mock("../ui/index.ts", async () => ({
  ...(await (await import("../test/bot-chat.tsx")).uiMock()),
  IconButton: "IconButton",
  Spinner: "Spinner",
  SwipePager: "SwipePager",
  useConfirmDestructive: () => confirm,
  useSwipeTabsPager: (
    values: readonly string[],
    value: string,
    onChange: (id: string) => void,
  ) => ({
    selectedIndex: values.indexOf(value),
    onChange,
  }),
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "folder" }));

const confirm = vi.hoisted(() => vi.fn<(request: ConfirmDestructiveRequest) => void>());
const BYTES = new Uint8Array([137, 80, 78, 71]);
const read = vi.fn<(input: unknown) => unknown>(() => ({ data: BYTES, mediaType: "image/png" }));

function picture(id: string, more: Partial<BotAttachment> = {}): BotAttachment {
  return {
    id,
    name: `${id}.png`,
    mediaType: "image/png",
    size: 421_888,
    kind: { type: "image", width: 1440, height: 900 },
    bytes: { state: "kept" },
    quoted: false,
    ...more,
  };
}
const csv = picture("receipts", {
  name: "receipts-that-support-heard-about.csv",
  mediaType: "text/csv",
  kind: { type: "file" },
});

async function show(
  attachments: readonly BotAttachment[],
  {
    text = "Can you look?",
    live = true,
    skipped,
  }: {
    readonly text?: string;
    readonly live?: boolean;
    readonly skipped?: readonly SkippedAttachment[];
  } = {},
): Promise<Root & { readonly change: (now: readonly BotAttachment[]) => Promise<void> }> {
  const item: Extract<BotConversationItem, { kind: "user_message" }> = {
    id: "m1",
    kind: "user_message",
    botId: "iris",
    conversationId: "iris",
    turnId: "t1",
    seq: 1,
    createdAt: 1,
    text,
    source: { kind: "chat_account", label: "Lark" },
    attachments,
    skippedAttachments: skipped,
  };
  const target: BotActionTarget = {
    ...noLocalTasks().target,
    rpc: createFakeRpcClient(({ input }) => read(input)),
  };
  const queries = createTestQueryClient();
  const view = (now: readonly BotAttachment[]) => (
    <QueryClientProvider client={queries}>
      <BotAttachmentsProvider
        target={target}
        live={live}
        botName="Iris"
        computerName="Mac mini"
        items={[{ ...item, attachments: now }]}
      >
        <BotOwnerMessage
          item={{ ...item, attachments: now }}
          delivery={{ state: "delivered" }}
          onAction={vi.fn()}
          botId="iris"
          botName="Iris"
          computerName="Mac mini"
          online={live}
        />
      </BotAttachmentsProvider>
    </QueryClientProvider>
  );
  const root = render(view(attachments));
  await settle();
  return Object.assign(root, {
    async change(now: readonly BotAttachment[]) {
      await act(async () => root.render(view(now)));
      await settle();
    },
  });
}

const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 5)));
const all = (root: Root, type: string) => root.container.queryAll((one) => one.type === type);
const labels = (root: Root) =>
  root.container
    .queryAll((one) => typeof one.props.accessibilityLabel === "string")
    .map((one) => one.props.accessibilityLabel);
const labeled = (root: Root, label: string) => {
  const [found] = root.container.queryAll((one) => one.props.accessibilityLabel === label);
  if (!found) throw new Error(`Nothing is labeled "${label}".`);
  return found;
};

beforeEach(() => disk.clear());
afterEach(() => void vi.clearAllMocks());

test("one picture has its place before it is read, and keeps it", async () => {
  const answer = Promise.withResolvers<unknown>();
  read.mockReturnValueOnce(answer.promise);
  const root = await show([picture("pay")]);
  const place = { width: 272, height: 170 };
  expect(labeled(root, "Open pay.png").props.style).toEqual(place);
  expect(all(root, "Image")).toEqual([]);
  answer.resolve({ data: BYTES, mediaType: "image/png" });
  await act(() => vi.waitFor(() => expect(all(root, "Image")).toHaveLength(1)));
  expect(labeled(root, "Open pay.png").props.style).toEqual(place);
  expect(all(root, "Image")[0]?.props).toMatchObject({
    source: { uri: "data:image/png;base64,iVBORw==" },
    style: { top: 0, left: 0, width: 272, height: 170 },
  });
});

test("several pictures are squares, cut from the top", async () => {
  const tall = picture("phone", { kind: { type: "image", width: 1000, height: 2000 } });
  const root = await show([picture("pay"), tall, picture("log")], { text: "" });
  expect(root.container.queryAll((one) => one.props["aria-label"] === "3 pictures")).toHaveLength(
    1,
  );
  expect(labeled(root, "Open phone.png").props.style).toEqual({ width: 94, height: 94 });
  expect(all(root, "Image")[1]?.props.style).toMatchObject({
    top: 0,
    left: 0,
    width: 94,
    height: 188,
  });
  // A message without words has no bubble.
  expect(root.container.queryAll((one) => one.props.testID === "bot-msg-user-1")).toEqual([]);
});

test("a picture that did not load says so in its place and is read again on a press", async () => {
  read.mockImplementationOnce(() => {
    throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "gone");
  });
  const root = await show([picture("pay")]);
  await press(root, "pay.png. Not loaded. Try again");
  await settle();
  expect(labels(root)).toContain("Open pay.png");
  expect(all(root, "Image")).toHaveLength(1);
});

test("without its bytes or its computer a picture keeps its place and cannot be opened", async () => {
  const removed = picture("pay", { bytes: { state: "removed", reason: "by_owner" } });
  const away = await show([picture("pay")], { live: false });
  for (const [root, label] of [
    [await show([removed]), "pay.png. Removed by you"],
    [away, "pay.png. Shows when Mac mini is online"],
  ] as const) {
    const place = labeled(root, label).props;
    expect(place).toMatchObject({ accessibilityRole: "image", style: { width: 272, height: 170 } });
    expect(place.onPress).toBeUndefined();
  }
  expect(read).not.toHaveBeenCalled();
});

test("an opened picture is the original, says its place, and is saved to the photos", async () => {
  const root = await show([picture("pay"), picture("log")]);
  await press(root, "Open log.png");
  await settle();
  const viewer = labeled(root, "Close").parent?.parent;
  expect(viewer && textOf(viewer)).toContain("log.png2 of 2");
  expect(read).toHaveBeenLastCalledWith(
    expect.objectContaining({ attachment: expect.objectContaining({ attachmentId: "log" }) }),
  );
  await press(root, "Save");
  await settle();
  expect(MediaLibrary.requestPermissionsAsync).toHaveBeenCalledWith(true);
  expect(MediaLibrary.Asset.create).toHaveBeenCalledWith(
    "file:///cache/attachments/folder/log.png",
  );
  expect(all(root, "Pressable").map(textOf)).toContain("Saved");
  await press(root, "Close");
  expect(labels(root)).not.toContain("Close");
});

test("a picture that may not be added to the photos says how to allow it", async () => {
  vi.mocked(MediaLibrary.requestPermissionsAsync).mockResolvedValueOnce({
    granted: false,
  } as never);
  const root = await show([picture("pay")]);
  await press(root, "Open pay.png");
  await settle();
  await press(root, "Save");
  await settle();
  expect(textOf(root.container)).toContain(
    "Sigo may not add to your photos. You can allow it in the system settings.",
  );
  expect(MediaLibrary.Asset.create).not.toHaveBeenCalled();
});

const REMOVED = { state: "removed", reason: "by_owner" } as const;

test("removing a picture is asked once, and then the viewer closes", async () => {
  const root = await show([picture("pay"), picture("log")]);
  await press(root, "Open log.png");
  await settle();
  await press(root, "Remove\u2026");
  const [question] = confirm.mock.calls.at(-1) ?? [];
  expect(question).toMatchObject({
    title: "Remove this picture?",
    message:
      "It is deleted from Mac mini for good, and Iris no longer sees it. Your message stays.",
    confirmLabel: "Remove",
  });
  const target = { case: "one", value: { conversationId: "iris", attachmentId: "log" } };
  const asked = () => read.mock.calls.filter(([input]) => (input as { target?: unknown }).target);
  expect(asked()).toEqual([]);

  read.mockImplementationOnce(() => {
    throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "gone");
  });
  await act(async () => question?.onConfirm());
  await settle();
  expect(textOf(root.container)).toContain("Not removed. Check the connection and try again.");

  read.mockReturnValueOnce({ attachments: [] });
  await act(async () => question?.onConfirm());
  await settle();
  expect(asked()).toEqual([
    [expect.objectContaining({ target })],
    [expect.objectContaining({ target })],
  ]);
  expect(labels(root)).not.toContain("Close");
});

test("a picture whose bytes are gone keeps its place, with its name and why", async () => {
  const root = await show([
    picture("pay", { bytes: REMOVED }),
    picture("log", { bytes: { state: "removed", reason: "no_room" } }),
    { ...csv, bytes: { state: "removed", reason: "not_moved" } },
  ]);
  expect(textOf(labeled(root, "pay.png. Removed by you"))).toBe("pay.pngRemoved by you");
  expect(textOf(labeled(root, "log.png. Removed to make room"))).toContain("Removed to make room");
  expect(labeled(root, `${csv.name}. Not moved`).props.disabled).toBe(true);
  expect(read).not.toHaveBeenCalled();
});

test("a file is a row that hands its bytes to the system and is never drawn", async () => {
  const svg = picture("logo", {
    name: "logo.svg",
    mediaType: "image/svg+xml",
    kind: { type: "file" },
  });
  const root = await show([csv, svg]);
  expect(all(root, "Image")).toEqual([]);
  expect(read).not.toHaveBeenCalled();
  expect(textOf(root.container)).toContain("receipt\u2026rd-about.csv412 KB");
  await press(root, "Save receipts-that-support-heard-about.csv, 412 KB");
  await settle();
  const uri = "file:///cache/attachments/folder/receipts-that-support-heard-about.csv";
  expect(shareAsync).toHaveBeenCalledWith(uri, {});
  expect(disk.get(uri)).toEqual(BYTES);
});

test("a file that was not saved says so in the place of its size", async () => {
  read.mockImplementationOnce(() => {
    throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "gone");
  });
  const root = await show([csv]);
  await press(root, `Save ${csv.name}, 412 KB`);
  await settle();
  await press(root, `Save ${csv.name}, Not saved. Try again.`);
  await settle();
  expect(shareAsync).toHaveBeenCalledTimes(1);
  expect(labels(root)).toContain(`Save ${csv.name}, 412 KB`);
});

test("on Android a file goes into the folder that the person chooses", async () => {
  Platform.OS = "android";
  try {
    const root = await show([csv]);
    chooseFolder(undefined);
    await press(root, `Save ${csv.name}, 412 KB`);
    await settle();
    // Going back is no failure.
    expect(labels(root)).toContain(`Save ${csv.name}, 412 KB`);
    chooseFolder("content://documents");
    await press(root, `Save ${csv.name}, 412 KB`);
    await settle();
    expect(disk.get(`content://documents/${csv.name}`)).toEqual(BYTES);
    expect(labels(root)).toContain(`Save ${csv.name}, Saved`);
    expect(shareAsync).not.toHaveBeenCalled();
  } finally {
    Platform.OS = "ios";
  }
});

test("a file is removed as a picture is, and a copy that may be left is said", async () => {
  const root = await show([csv]);
  await press(root, `Remove ${csv.name}`);
  const [question] = confirm.mock.calls.at(-1) ?? [];
  expect(question).toMatchObject({
    title: "Remove this file?",
    message:
      "It is deleted from Mac mini for good, and Iris can no longer read it. Your message stays.",
  });
  read.mockImplementationOnce(() => {
    throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "gone");
  });
  await act(async () => question?.onConfirm());
  await settle();
  expect(textOf(root.container)).toContain("Not removed. Try again.");
  read.mockReturnValueOnce({ attachments: [], copiesMayRemainIn: ["Codex"] });
  await act(async () => question?.onConfirm());
  await settle();
  expect(textOf(root.container)).toContain("Codex may keep a copy in its history.");
});

test("an open picture that is removed on another device closes", async () => {
  const root = await show([picture("pay"), picture("log")]);
  await press(root, "Open log.png");
  await settle();
  expect(labels(root)).toContain("Close");
  await root.change([picture("pay"), picture("log", { bytes: REMOVED })]);
  expect(labels(root)).not.toContain("Close");
});

test("where it came from and what was not added are lines under the words", async () => {
  const root = await show([], {
    skipped: [
      { name: "pay-click.mov", reason: "not_accepted" },
      { name: "trace.zip", reason: "not_downloaded" },
    ],
  });
  expect(all(root, "Text").map(textOf)).toEqual([
    "Can you look?",
    "via \u2068Lark\u2069",
    "\u2068pay-click.mov\u2069 was not added. Iris does not take videos.",
    "\u2068trace.zip\u2069 was not added. Lark did not send it.",
  ]);
});

test("the name of a file from outside stays one name in its own directory", () => {
  expect(fileName("receipts.csv")).toBe("receipts.csv");
  expect(fileName("../../etc/passwd")).toBe("_.._etc_passwd");
  expect(fileName("a\u202Egnp.exe")).toBe("a_gnp.exe");
  expect(fileName(" .. ")).toBe("attachment");
  const long = fileName(`${"\u{1f600}".repeat(200)}.csv`);
  expect(new TextEncoder().encode(long).length).toBeLessThan(255);
  expect(long.endsWith(".csv")).toBe(true);
});

test("a model that cannot see is said once, under the last picture, until the Bot gets another model", async () => {
  let botSeesImages = false;
  const target: BotActionTarget = {
    ...noLocalTasks().target,
    rpc: createFakeRpcClient(({ method }) =>
      method === "GetOverview" ? { botSeesImages } : { data: BYTES, mediaType: "image/png" },
    ),
  };
  const said = (id: string, attachments: readonly BotAttachment[]): BotConversationItem => ({
    id,
    kind: "user_message",
    botId: "iris",
    conversationId: "iris",
    turnId: id,
    seq: 1,
    createdAt: 1,
    text: id,
    source: { kind: "trusted_device" },
    attachments,
  });
  const items = [said("First", [picture("a")]), said("Second", [picture("b")]), said("Third", [])];
  const onChangeModel = vi.fn();
  const queries = createTestQueryClient();
  const root = render(
    <QueryClientProvider client={queries}>
      <BotChatTimeline
        onOpenTask={vi.fn()}
        scroll={{ list: { current: null }, timeline: {}, scrollProps: {} } as never}
        // What the timeline reads of a conversation.
        conversation={
          {
            target,
            state: { bot: { id: "iris", name: "Iris" }, items },
            liveConversation: createBotConversationStore("iris"),
          } as never
        }
        computerName="Mac mini"
        items={items}
        cardsById={new Map()}
        now={1}
        active={false}
        taskCards={null}
        onProblem={vi.fn()}
        onOpenBot={vi.fn()}
        onOpenRoutine={vi.fn()}
        onOpenOutside={vi.fn()}
        onOpenMemory={vi.fn()}
        onUndoMemory={undefined}
        onChangeModel={onChangeModel}
        waiting={{
          find: () => undefined,
          isCanceled: () => false,
          shows: () => "line",
          act: vi.fn(),
        }}
        onRetryCard={vi.fn()}
      />
    </QueryClientProvider>,
  );
  // However busy the computer is that runs this.
  const read = () =>
    act(() => vi.waitFor(() => expect(queries.isFetching()).toBe(0), { timeout: 5_000 }));
  await read();
  const lines = () => all(root, "Text").map(textOf);
  const line = "Iris\u2019s model cannot see images.";
  expect(lines()).toEqual(["First", "Second", line, "Change model", "Third"]);
  await press(root, "Change model");
  expect(onChangeModel).toHaveBeenCalledOnce();

  botSeesImages = true;
  await act(() => queries.invalidateQueries());
  // React Query tells the timeline after the answer is in, not together with it.
  await act(() =>
    vi.waitFor(() => expect(lines()).toEqual(["First", "Second", "Third"]), { timeout: 5_000 }),
  );
});

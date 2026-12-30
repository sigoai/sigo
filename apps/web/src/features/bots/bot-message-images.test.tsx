import type { MessageOutcome } from "@sigo/bots/client";
import { NEW_BOT_CONVERSATION, type BotMessageInput } from "@sigo/bots/contract";
import type { BotAsk } from "@sigo/bots/headless";
import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import { BotChatComposer } from "./bot-chat-composer.tsx";
import { forgetBotWork } from "./bot-drafts.ts";
import { BotMessageImagesArea } from "./bot-message-images.tsx";
import { quietBottom } from "./testing/chat-bottom.ts";
import { iris } from "./testing/iris.ts";

const bot = { environmentId: iris.environmentId, botId: iris.id };

beforeEach(() => {
  forgetBotWork(bot);
  // jsdom has neither.
  URL.createObjectURL = () => "blob:sigo-test";
  URL.revokeObjectURL = () => undefined;
});

const png = (name: string, size = 1, type = "image/png") => {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: size });
  // jsdom has no Blob.arrayBuffer.
  file.arrayBuffer = () => Promise.resolve(new ArrayBuffer(1));
  return file;
};
const log = (name = "app.log", size = 84 * 1024) => png(name, size, "text/plain");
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

/** The computer of Iris: `put` answers each upload by the name of its file, and it says which ones it was told to remove. */
function show({
  put = (name) => attachment(name.replace(".png", "")),
  say = () => "sent",
  seesImages = true,
  asks = [],
  field: first,
}: {
  put?: (name: string, operationId: string) => unknown;
  say?: (message: BotMessageInput) => MessageOutcome;
  seesImages?: boolean;
  asks?: readonly BotAsk[];
  /** Whose message field it is, when that conversation is not begun. */
  field?: string;
} = {}) {
  const waitsIn: string[] = [];
  const removed: string[] = [];
  const uploads: { readonly name: string; readonly operationId: string }[] = [];
  const said: BotMessageInput[] = [];
  const onOpenModelSettings = vi.fn();
  const rpc = createFakeRpcClient(({ method, input }) => {
    // A request of the protocol, read as the test needs it.
    const target = input["target"] as {
      value: { name: string; operationId: string; attachmentId: string; conversationId: string };
    };
    if (method === "PutBotAttachment") {
      const { name, operationId } = target.value;
      uploads.push({ name, operationId });
      waitsIn.push(target.value.conversationId);
      return put(name, operationId);
    }
    if (method === "RemoveBotAttachment") {
      removed.push(target.value.attachmentId);
      return { attachments: [] };
    }
    if (method === "GetOverview") return { botSeesImages: seesImages };
    return new Promise(() => undefined);
  });
  const queries = createTestQueryClient();
  function Page({
    online,
    field,
  }: {
    readonly online: boolean;
    readonly field?: string | undefined;
  }) {
    const [draft, setDraft] = useState("");
    return (
      <BotMessageImagesArea
        place={{
          target: { environmentKey: "env", rpc },
          botId: iris.id,
          conversationId: iris.ownerConversationId,
        }}
        field={field}
        environmentId={iris.environmentId}
        botName="Iris"
        computerName="Studio"
        online={online}
      >
        {(images) => (
          <BotChatComposer
            {...quietBottom}
            asks={asks}
            canReadLive={online}
            draft={draft}
            onDraftChange={setDraft}
            images={images}
            onSend={(message) => {
              said.push(message);
              return Promise.resolve(say(message));
            }}
            onOpenModelSettings={onOpenModelSettings}
          />
        )}
      </BotMessageImagesArea>
    );
  }
  const page = (online: boolean, field = first) => (
    <QueryClientProvider client={queries}>
      <Page online={online} field={field} />
    </QueryClientProvider>
  );
  const view = render(page(true));
  return {
    uploads,
    waitsIn,
    removed,
    said,
    onOpenModelSettings,
    online: (online: boolean) => view.rerender(page(online)),
    /** Another conversation in the same place of the page. */
    go: (field?: string) => view.rerender(page(true, field)),
    leave: view.unmount,
  };
}

const field = () => screen.getByRole("textbox", { name: "Message Iris" });
const send = () => screen.getByRole("button", { name: "Send" });
const paste = (...files: readonly File[]) => fireEvent.paste(field(), { clipboardData: { files } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const refused = (code: string) => () =>
  Promise.reject(new DaemonRpcError(StatusCode.INTERNAL, code, "No."));

test("what waits for a new conversation waits in Main on the computer, and in the field of the new one", async () => {
  const computer = show({ field: NEW_BOT_CONVERSATION });
  paste(png("plan.png"));
  await waitFor(() => expect(computer.waitsIn).toEqual([iris.ownerConversationId]));
  expect(screen.getByRole("button", { name: "Remove plan.png" })).toBeDefined();
  // Main has a field of its own.
  computer.go(iris.ownerConversationId);
  expect(screen.queryByRole("button", { name: "Remove plan.png" })).toBeNull();
  computer.go(NEW_BOT_CONVERSATION);
  await waitFor(() => expect(send()).toHaveProperty("disabled", false));
  fireEvent.click(send());
  await waitFor(() =>
    expect(computer.said).toEqual([expect.objectContaining({ attachmentIds: ["plan"] })]),
  );
});

test("a picture that is pasted uploads at once and goes without a word", async () => {
  const { uploads, said } = show();
  expect(send()).toBeDisabled();
  paste(png("pay.png"));
  await waitFor(() => expect(uploads).toHaveLength(1));
  fireEvent.click(send());
  await waitFor(() => expect(said).toMatchObject([{ text: "", attachmentIds: ["pay"] }]));
  await waitFor(() => expect(screen.queryByRole("group", { name: /attachment/ })).toBeNull());
  expect(send()).toBeDisabled();
});

test("one that fails says why in its own place, and only it is tried again or taken out", async () => {
  const answers: (() => unknown)[] = [
    refused("attachment_no_room"),
    refused(""),
    () => attachment("log"),
  ];
  const { uploads, removed, said } = show({
    put: (name) => (name === "log.png" ? answers.shift()?.() : attachment("pay")),
  });
  paste(png("pay.png"), png("log.png"));
  expect(await screen.findByText("Studio is out of space.")).toBeVisible();
  press("Try again with log.png");
  expect(await screen.findByText("Not added.")).toBeVisible();
  // The words and the others are not held back.
  fireEvent.change(field(), { target: { value: "Look" } });
  fireEvent.click(send());
  await waitFor(() => expect(said).toMatchObject([{ text: "Look", attachmentIds: ["pay"] }]));
  expect(field()).toHaveValue("");
  press("Try again with log.png");
  await waitFor(() => expect(uploads).toHaveLength(4));
  // Another try is the same upload, so the computer does not store it twice.
  const ids = uploads.filter(({ name }) => name === "log.png").map((each) => each.operationId);
  expect(new Set(ids).size).toBe(1);
  await waitFor(() => expect(screen.queryByText("Not added.")).toBeNull());
  press("Remove log.png");
  await waitFor(() => expect(removed).toEqual(["log"]));
  expect(screen.queryByRole("group", { name: /attachment/ })).toBeNull();
});

test("one that is taken out while it uploads is deleted from the computer when it gets there", async () => {
  let arrive: (reply: unknown) => void = () => undefined;
  const { uploads, removed } = show({ put: () => new Promise((resolve) => (arrive = resolve)) });
  paste(png("secret.png"));
  await waitFor(() => expect(uploads).toHaveLength(1));
  press("Remove secret.png");
  expect(removed).toEqual([]);
  arrive(attachment("secret"));
  await waitFor(() => expect(removed).toEqual(["secret"]));
});

test("Send waits for what uploads, and keeps the words until it goes", async () => {
  let arrive: (reply: unknown) => void = () => undefined;
  const { uploads, said } = show({ put: () => new Promise((resolve) => (arrive = resolve)) });
  paste(png("pay.png"));
  await waitFor(() => expect(uploads).toHaveLength(1));
  expect(screen.getByText("Uploading 1 image")).toBeVisible();
  fireEvent.change(field(), { target: { value: "Look" } });
  fireEvent.click(send());
  const note = "Uploading 1 image. It is sent when that is done.";
  expect(await screen.findByText(note)).toBeVisible();
  expect(field()).toHaveValue("Look");
  expect(send()).toBeDisabled();
  expect(said).toEqual([]);
  arrive(attachment("pay"));
  await waitFor(() => expect(said).toMatchObject([{ text: "Look", attachmentIds: ["pay"] }]));
  expect(field()).toHaveValue("");
});

test("one that is too large says so, and the eleventh is not taken", async () => {
  const { uploads } = show();
  paste(png("large.png", 20 * 1024 * 1024 + 1));
  expect(screen.getByText("This is over 20 MB. Choose a smaller one.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();
  // It cannot go, so there is nothing to send.
  expect(send()).toBeDisabled();
  press("Remove large.png");
  paste(...Array.from({ length: 11 }, (_, n) => png(`${n}.png`, 20 * 1024 * 1024)));
  expect(screen.getByText("A message takes up to 10 attachments.")).toBeVisible();
  const tray = screen.getByRole("group", { name: "10 attachments" });
  expect(within(tray).queryByRole("button", { name: "Remove 10.png" })).toBeNull();
  await waitFor(() => expect(uploads).toHaveLength(10));
  press("Remove 0.png");
  expect(screen.queryByText("A message takes up to 10 attachments.")).toBeNull();
});

test("a drop anywhere on the conversation adds pictures and files", async () => {
  const { uploads } = show();
  const over = { dataTransfer: { types: ["Files"], files: [], dropEffect: "none" } };
  fireEvent.dragOver(field(), over);
  const notice = screen.getByText("Drop to add to your message");
  expect(screen.getByText("Up to 10 images and files, 20 MB each")).toBeVisible();
  const files = [png("pay.png"), png("notes.pdf", 1, "application/pdf")];
  fireEvent.drop(notice, { dataTransfer: { types: ["Files"], files } });
  expect(screen.queryByText("Drop to add to your message")).toBeNull();
  await waitFor(() => expect(uploads.map(({ name }) => name)).toEqual(["pay.png", "notes.pdf"]));
  expect(screen.getByRole("group", { name: "2 attachments" })).toBeVisible();
});

test("a folder is left out, and the files beside it are added", async () => {
  const { uploads } = show();
  const entry = (name: string, isDirectory: boolean) => ({
    kind: "file",
    webkitGetAsEntry: () => ({ name, isDirectory }),
  });
  const items = [entry("src", true), entry("app.log", false)];
  fireEvent.drop(field(), {
    dataTransfer: { types: ["Files"], files: [png("src", 96, ""), log()], items },
  });
  expect(screen.getByText("A folder cannot be added. Choose the files in it.")).toBeVisible();
  await waitFor(() => expect(uploads.map(({ name }) => name)).toEqual(["app.log"]));
});

test("a file stands with its name and size, and goes without a word", async () => {
  let arrive: (reply: unknown) => void = () => undefined;
  const { uploads, said } = show({
    put: () => new Promise((resolve) => (arrive = resolve)),
    seesImages: false,
  });
  paste(log());
  await waitFor(() => expect(uploads).toHaveLength(1));
  expect(screen.getByText("app.log")).toBeVisible();
  expect(screen.getByText("84 KB")).toBeVisible();
  expect(screen.getByText("Uploading 1 file")).toBeVisible();
  expect(screen.queryByRole("img")).toBeNull();
  arrive(attachment("log", "file"));
  await waitFor(() => expect(screen.queryByText("Uploading 1 file")).toBeNull());
  // That a model cannot see says nothing about a file.
  expect(screen.queryByText(/cannot see images/)).toBeNull();
  fireEvent.click(send());
  await waitFor(() => expect(said).toMatchObject([{ text: "", attachmentIds: ["log"] }]));
});

test("a file in trouble says why in its own place, with the same limits as a picture", async () => {
  const answers = [refused("attachment_no_room"), () => attachment("log", "file")];
  const { uploads } = show({ put: () => answers.shift()?.() });
  paste(log("trace.zip", 20 * 1024 * 1024 + 1), log());
  expect(screen.getByText("This is over 20 MB. Choose a smaller one.")).toBeVisible();
  expect(await screen.findByText("Studio is out of space.")).toBeVisible();
  press("Try again with app.log");
  expect(await screen.findByText("84 KB")).toBeVisible();
  expect(uploads.map(({ name }) => name)).toEqual(["app.log", "app.log"]);
  paste(...Array.from({ length: 9 }, (_, n) => log(`${n}.log`)));
  expect(screen.getByText("A message takes up to 10 attachments.")).toBeVisible();
  expect(screen.getByRole("group", { name: "10 attachments" })).toBeVisible();
  press("Remove trace.zip");
  expect(screen.queryByText("This is over 20 MB. Choose a smaller one.")).toBeNull();
});

test("a file that is only called a picture stands as a file once the computer has read it", async () => {
  show({ put: () => attachment("fake", "file"), seesImages: false });
  paste(png("fake.png", 2048));
  expect(await screen.findByText("2 KB")).toBeVisible();
  expect(screen.getByText("fake.png")).toBeVisible();
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.queryByText(/cannot see images/)).toBeNull();
});

test("the menu offers pictures in one item and every file in the other", async () => {
  const { uploads } = show();
  const accepts = (input: Element | null) => input?.getAttribute("accept");
  const [images, files] = document.querySelectorAll('input[type="file"]');
  expect(accepts(images ?? null)).toBe("image/png,image/jpeg,image/gif,image/webp");
  expect(accepts(files ?? null)).toBeNull();
  fireEvent.change(files as Element, { target: { files: [log()] } });
  await waitFor(() => expect(uploads).toHaveLength(1));
  fireEvent.pointerDown(screen.getByRole("button", { name: "Message actions" }), { button: 0 });
  expect(await screen.findByRole("menuitem", { name: "Add image\u2026" })).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "Add file\u2026" })).toBeVisible();
});

test("a model that cannot see is said before the picture is sent", async () => {
  const { onOpenModelSettings } = show({ seesImages: false });
  expect(screen.queryByText(/cannot see images/)).toBeNull();
  paste(png("pay.png"));
  expect(await screen.findByText("Iris\u2019s model cannot see images.")).toBeVisible();
  press("Change model");
  expect(onOpenModelSettings).toHaveBeenCalledOnce();
});

test("while the computer is offline a picture waits with the words, and it goes when it is back", async () => {
  const { uploads, said, online } = show();
  online(false);
  paste(png("pay.png"));
  fireEvent.change(field(), { target: { value: "Look" } });
  expect(screen.getByRole("img", { name: "pay.png" })).toBeVisible();
  expect(screen.queryByText(/Uploading|Not added/)).toBeNull();
  expect(send()).toBeDisabled();
  expect(uploads).toEqual([]);
  online(true);
  await waitFor(() => expect(uploads).toHaveLength(1));
  fireEvent.click(send());
  await waitFor(() => expect(said).toMatchObject([{ text: "Look", attachmentIds: ["pay"] }]));
});

test("a message that does not go in gives its picture back, also to the next page", async () => {
  const outcomes: MessageOutcome[] = ["not_sent", "attachments_gone", "sent"];
  const first = show({ say: () => outcomes.shift() ?? "sent" });
  paste(png("pay.png"));
  fireEvent.click(send());
  await waitFor(() => expect(first.said).toHaveLength(1));
  await waitFor(() => expect(send()).toBeEnabled());
  // It is still on the computer.
  expect(first.uploads).toHaveLength(1);
  fireEvent.click(send());
  // The computer deleted it after a day: it is uploaded again, as another one.
  await waitFor(() => expect(first.uploads).toHaveLength(2));
  // The first try may have arrived without an answer, so the second one was the same message.
  expect(first.said[1]).toEqual(first.said[0]);
  expect(first.said[0]?.operationId).toBeTypeOf("string");
  expect(first.uploads[0]?.operationId).not.toBe(first.uploads[1]?.operationId);
  await act(() => Promise.resolve());
  first.leave();

  const next = show();
  expect(screen.getByRole("button", { name: "Remove pay.png" })).toBeVisible();
  fireEvent.click(send());
  await waitFor(() => expect(next.said).toHaveLength(1));
});

test("an answer goes without the pictures, which wait for the next message", async () => {
  const ask = {
    from: "bot",
    key: "card_1",
    since: 1,
    card: {
      id: "card_1",
      kind: "question",
      status: "pending",
      payload: { title: "Pay page", prompt: "Which color?", options: [] },
    },
  } as unknown as BotAsk;
  const { said } = show({ asks: [ask] });
  paste(png("pay.png"));
  expect(
    screen.getByText("Attachments do not go with an answer. They wait for your next message."),
  ).toBeVisible();
  expect(send()).toBeDisabled();
  fireEvent.change(field(), { target: { value: "Blue" } });
  fireEvent.click(send());
  expect(said).toEqual([]);
  expect(screen.getByRole("button", { name: "Remove pay.png" })).toBeVisible();
});

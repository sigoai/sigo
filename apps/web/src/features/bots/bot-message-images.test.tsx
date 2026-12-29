import type { BotMessageInput } from "@sigo/bots/contract";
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
import type { MessageOutcome } from "./use-message-images.ts";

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
const attachment = (id: string) => ({
  attachment: {
    id,
    name: `${id}.png`,
    mediaType: "image/png",
    size: 1,
    kind: { case: "image", value: { width: 1, height: 1 } },
    bytes: { case: "kept", value: {} },
  },
});

const overview = ({ provider, modelId }: { provider: string; modelId: string }) => ({
  environmentId: iris.environmentId,
  credentials: [
    {
      id: "cred_1",
      environmentId: iris.environmentId,
      provider,
      mode: "byok_api",
      keyLast4: "4f2a",
      status: "ok",
      createdAt: 1,
      updatedAt: 1,
    },
  ],
  botModel: {
    botId: iris.id,
    brain: { mode: "byok_api", provider, modelId, credentialId: "cred_1" },
    updatedAt: 1,
  },
});

/** The computer of Iris: `put` answers each upload by the name of its file, and it says which ones it was told to remove. */
function show({
  put = (name) => attachment(name.replace(".png", "")),
  say = () => "sent",
  model = { provider: "anthropic", modelId: "claude-sonnet-4-6" },
  asks = [],
}: {
  put?: (name: string, operationId: string) => unknown;
  say?: (message: BotMessageInput) => MessageOutcome;
  model?: { provider: string; modelId: string };
  asks?: readonly BotAsk[];
} = {}) {
  const removed: string[] = [];
  const uploads: { readonly name: string; readonly operationId: string }[] = [];
  const said: BotMessageInput[] = [];
  const onOpenModelSettings = vi.fn();
  const rpc = createFakeRpcClient(({ method, input }) => {
    // A request of the protocol, read as the test needs it.
    const target = input["target"] as {
      value: { name: string; operationId: string; attachmentId: string };
    };
    if (method === "PutBotAttachment") {
      const { name, operationId } = target.value;
      uploads.push({ name, operationId });
      return put(name, operationId);
    }
    if (method === "RemoveBotAttachment") {
      removed.push(target.value.attachmentId);
      return { attachments: [] };
    }
    if (method === "GetOverview") return overview(model);
    return new Promise(() => undefined);
  });
  const queries = createTestQueryClient();
  function Page({ online }: { readonly online: boolean }) {
    const [draft, setDraft] = useState("");
    return (
      <BotMessageImagesArea
        place={{
          target: { environmentKey: "env", rpc },
          botId: iris.id,
          conversationId: iris.ownerConversationId,
        }}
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
  const page = (online: boolean) => (
    <QueryClientProvider client={queries}>
      <Page online={online} />
    </QueryClientProvider>
  );
  const view = render(page(true));
  return {
    uploads,
    removed,
    said,
    onOpenModelSettings,
    online: (online: boolean) => view.rerender(page(online)),
    leave: view.unmount,
  };
}

const field = () => screen.getByRole("textbox", { name: "Message Iris" });
const send = () => screen.getByRole("button", { name: "Send" });
const paste = (...files: readonly File[]) => fireEvent.paste(field(), { clipboardData: { files } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const refused = (code: string) => () =>
  Promise.reject(new DaemonRpcError(StatusCode.INTERNAL, code, "No."));

test("a picture that is pasted uploads at once and goes without a word", async () => {
  const { uploads, said } = show();
  expect(send()).toBeDisabled();
  paste(png("pay.png"));
  await waitFor(() => expect(uploads).toHaveLength(1));
  fireEvent.click(send());
  await waitFor(() => expect(said).toEqual([{ text: "", attachmentIds: ["pay"] }]));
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
  await waitFor(() => expect(said).toEqual([{ text: "Look", attachmentIds: ["pay"] }]));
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
  await waitFor(() => expect(said).toEqual([{ text: "Look", attachmentIds: ["pay"] }]));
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

test("a drop anywhere on the conversation adds pictures, and another file says that it is not taken", async () => {
  const { uploads } = show();
  const over = { dataTransfer: { types: ["Files"], files: [], dropEffect: "none" } };
  fireEvent.dragOver(field(), over);
  const notice = screen.getByText("Drop to add to your message");
  expect(screen.getByText("Up to 10 images, 20 MB each")).toBeVisible();
  const files = [png("pay.png"), png("notes.pdf", 1, "application/pdf")];
  fireEvent.drop(notice, { dataTransfer: { types: ["Files"], files } });
  expect(screen.queryByText("Drop to add to your message")).toBeNull();
  expect(screen.getByText("Iris does not take this type.")).toBeVisible();
  await waitFor(() => expect(uploads.map(({ name }) => name)).toEqual(["pay.png"]));
});

test("a model that cannot see is said before the picture is sent", async () => {
  const { onOpenModelSettings } = show({
    model: { provider: "deepseek", modelId: "deepseek-chat" },
  });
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
  await waitFor(() => expect(said).toEqual([{ text: "Look", attachmentIds: ["pay"] }]));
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
    screen.getByText("Images do not go with an answer. They wait for your next message."),
  ).toBeVisible();
  expect(send()).toBeDisabled();
  fireEvent.change(field(), { target: { value: "Blue" } });
  fireEvent.click(send());
  expect(said).toEqual([]);
  expect(screen.getByRole("button", { name: "Remove pay.png" })).toBeVisible();
});

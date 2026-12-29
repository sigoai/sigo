import type { BotAttachment } from "@sigo/bots/contract";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import { downloadFile } from "../../ui/lib/download-file.ts";
import { BotReplyBody } from "./bot-reply-body.tsx";
import { BotUserMessage } from "./bot-user-message.tsx";
import { iris } from "./testing/iris.ts";

vi.mock(import("../../ui/lib/download-file.ts"), () => ({ downloadFile: vi.fn() }));

const PNG = new Uint8Array([137, 80, 78, 71]);

beforeEach(() => {
  vi.mocked(downloadFile).mockClear();
  // Everything is on the screen.
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      readonly #seen: (entries: readonly { isIntersecting: boolean }[]) => void;
      constructor(seen: (entries: readonly { isIntersecting: boolean }[]) => void) {
        this.#seen = seen;
      }
      observe() {
        this.#seen([{ isIntersecting: true }]);
      }
      disconnect() {}
    },
  );
  URL.createObjectURL = vi.fn(() => "blob:picture");
  URL.revokeObjectURL = vi.fn();
});

const picture = (id: string, name: string): BotAttachment => ({
  id,
  name,
  mediaType: "image/png",
  size: 421_888,
  kind: { type: "image", width: 1440, height: 900 },
  bytes: { state: "kept" },
  quoted: false,
});
const file = (id: string, name: string, mediaType: string): BotAttachment => ({
  ...picture(id, name),
  mediaType,
  size: 1_258_291,
  kind: { type: "file" },
});

type Item = ComponentProps<typeof BotUserMessage>["item"];
const said = (extra: Partial<Item>): Item => ({
  kind: "user_message",
  id: "item_1",
  botId: iris.id,
  conversationId: "conv_1",
  seq: 1,
  turnId: "turn_1",
  createdAt: 1,
  text: "Can you look?",
  source: { kind: "trusted_device" },
  ...extra,
});

function show(
  extra: Partial<Item>,
  { online = true, answer }: { online?: boolean; answer?: () => unknown } = {},
) {
  const reply = vi.fn((_call: { readonly input: Record<string, unknown> }): unknown =>
    answer ? answer() : { data: PNG, mediaType: "image/png" },
  );
  const reach = { target: { environmentKey: "env", rpc: createFakeRpcClient(reply) }, online };
  const queries = createTestQueryClient();
  const message = (now: boolean) => (
    <QueryClientProvider client={queries}>
      <BotUserMessage item={said(extra)} botName="Iris" reach={{ ...reach, online: now }} />
    </QueryClientProvider>
  );
  const { rerender } = render(message(online));
  return { reply, setOnline: (now: boolean) => rerender(message(now)) };
}

test("the place of a picture is there before the picture and does not change with it", async () => {
  let arrive: ((reply: unknown) => void) | undefined;
  // The executor runs at once, so `arrive` is set before anything can call it.
  const bytes = new Promise((resolve) => (arrive = resolve));
  show({ attachments: [picture("a", "safari-pay.png")] }, { answer: () => bytes });
  const group = screen.getByRole("group", { name: "1 picture" });
  const place = within(group).getByRole("img", { name: "safari-pay.png" }).parentElement;
  expect(place).toHaveStyle({ width: "320px", aspectRatio: "320 / 200" });
  arrive?.({ data: PNG, mediaType: "image/png" });
  const open = await within(group).findByRole("button", { name: "Open safari-pay.png" });
  expect(open.parentElement).toBe(place);
  expect(place).toHaveStyle({ width: "320px", aspectRatio: "320 / 200" });
});

test("several pictures come in order, open in full, and the arrow keys go to the others", async () => {
  const { reply } = show({
    text: "",
    attachments: [picture("a", "one.png"), picture("b", "two.png"), picture("c", "three.png")],
  });
  expect(document.querySelector('[data-slot="bot-user-message"]')).toBeNull();
  const group = screen.getByRole("group", { name: "3 pictures" });
  await waitFor(() => expect(within(group).getAllByRole("button")).toHaveLength(3));
  const two = within(group).getByRole("button", { name: "Open two.png" });
  two.focus();
  fireEvent.click(two);
  const viewer = await screen.findByRole("dialog", { name: "two.png" });
  expect(viewer).toHaveTextContent("1440 \u00d7 900 \u00b7 412 KB");
  expect(viewer).toHaveTextContent("2 of 3");
  const save = within(viewer).getByRole("button", { name: "Save" });
  await waitFor(() => expect(save).toBeEnabled());
  expect(reply.mock.calls.at(-1)?.[0].input).toMatchObject({
    attachment: { conversationId: "conv_1", attachmentId: "b" },
  });
  fireEvent.click(save);
  expect(downloadFile).toHaveBeenCalledWith(PNG, "two.png", "application/octet-stream");
  fireEvent.keyDown(viewer, { key: "ArrowRight" });
  expect(viewer).toHaveTextContent("3 of 3");
  fireEvent.keyDown(viewer, { key: "ArrowRight" });
  expect(viewer).toHaveTextContent("one.png");
  fireEvent.click(within(viewer).getByRole("button", { name: "Previous picture" }));
  expect(viewer).toHaveTextContent("three.png");
  fireEvent.click(within(viewer).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(two).toHaveFocus());
});

test("an SVG and a web page are rows that are saved, never drawn and never read before", async () => {
  const { reply } = show({
    attachments: [file("s", "logo.svg", "image/svg+xml"), file("h", "page.html", "text/html")],
  });
  expect(screen.queryByRole("img")).toBeNull();
  expect(document.querySelector("img, iframe, object, embed")).toBeNull();
  expect(reply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Save logo.svg, 1.2 MB" }));
  await waitFor(() =>
    expect(downloadFile).toHaveBeenCalledWith(PNG, "logo.svg", "application/octet-stream"),
  );
  expect(document.querySelector("img, iframe, object, embed")).toBeNull();
});

test("a file that was not saved says so and can be saved again", async () => {
  let broken = true;
  show(
    { attachments: [file("s", "a.csv", "text/csv")] },
    {
      answer: () => {
        if (broken) throw new Error("gone");
        return { data: PNG, mediaType: "text/csv" };
      },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: /^Save a.csv/ }));
  expect(await screen.findByText("Not saved. Try again")).toBeVisible();
  expect(downloadFile).not.toHaveBeenCalled();
  broken = false;
  fireEvent.click(screen.getByRole("button", { name: /^Save a.csv/ }));
  await waitFor(() => expect(downloadFile).toHaveBeenCalledTimes(1));
});

test("a picture that did not load is asked for again in its own place", async () => {
  let broken = true;
  show(
    { attachments: [picture("a", "one.png")] },
    {
      answer: () => {
        if (broken) throw new Error("gone");
        return { data: PNG, mediaType: "image/png" };
      },
    },
  );
  const again = await screen.findByRole("button", { name: "Try again with one.png" });
  broken = false;
  fireEvent.click(again);
  expect(await screen.findByRole("button", { name: "Open one.png" })).toBeVisible();
});

test("offline, a picture that was shown before still shows, and another keeps its place", async () => {
  const shown = show({ attachments: [picture("a", "one.png")] });
  await screen.findByRole("button", { name: "Open one.png" });
  shown.setOnline(false);
  expect(screen.getByRole("button", { name: "Open one.png" })).toBeVisible();
  const other = show(
    { attachments: [picture("b", "two.png"), file("f", "a.csv", "text/csv")] },
    { online: false },
  );
  expect(screen.getByRole("img", { name: "two.png" })).toBeVisible();
  expect(screen.getByRole("button", { name: /^Save a.csv/ })).toBeDisabled();
  expect(other.reply).not.toHaveBeenCalled();
});

test("what was skipped is a quiet line under where the message came from", () => {
  show({
    source: { kind: "chat_account", label: "Lark" },
    skippedAttachments: [
      { name: "pay-click.mov", reason: "not_accepted" },
      { name: "a.png", reason: "not_downloaded" },
    ],
  });
  const lines = [...document.querySelectorAll('[data-slot="message-skipped"]')];
  expect(lines.map((line) => line.textContent)).toEqual([
    "pay-click.mov was not added. Iris does not take videos.",
    "a.png was not added. Lark did not send it.",
  ]);
  const via = screen.getByText("Lark").parentElement;
  expect(via).toHaveTextContent("via Lark");
  expect(via?.compareDocumentPosition(lines[0]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

test("a reply of the Bot carries attachments too, above its words", async () => {
  const rpc = createFakeRpcClient(() => ({ data: PNG, mediaType: "image/png" }));
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <BotReplyBody
        botName="Iris"
        reach={{ target: { environmentKey: "env", rpc }, online: true }}
        item={{
          kind: "assistant_message",
          id: "item_2",
          botId: iris.id,
          conversationId: iris.id,
          seq: 2,
          turnId: "turn_1",
          createdAt: 2,
          parts: [{ kind: "text", id: "text", text: "Here it is." }],
          attachments: [picture("a", "after.png")],
        }}
      />
    </QueryClientProvider>,
  );
  const open = await screen.findByRole("button", { name: "Open after.png" });
  expect(open.compareDocumentPosition(screen.getByText("Here it is."))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});

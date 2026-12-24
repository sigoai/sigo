import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { ChatCommand, ChatFileMatch } from "./chat-composer-pickers.tsx";
import { ChatComposer } from "./chat-composer.tsx";
import { createChatDrafts } from "./chat-drafts.ts";

const FILES: ChatFileMatch[] = [
  {
    mention: "apps/web/chat-thread.tsx",
    name: "chat-thread.tsx",
    dir: "apps/web",
    matches: [[0, 4]],
  },
  { mention: "apps/web/chat-tool-row.tsx", name: "chat-tool-row.tsx", dir: "apps/web" },
];

function renderComposer() {
  const onSend = vi.fn();
  const searchFiles = vi.fn(async () => FILES);
  render(<ChatComposer onSend={onSend} searchFiles={searchFiles} />);
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message claude" });
  return { onSend, searchFiles, input };
}

describe("ChatComposer @ picker", () => {
  test("lists matching files above the box, moves with the arrows and inserts the pick as @path", async () => {
    const { onSend, searchFiles, input } = renderComposer();
    fireEvent.change(input, { target: { value: "Compare @chat" } });
    const list = await screen.findByRole("listbox", { name: "Files matching chat" });
    expect(searchFiles).toHaveBeenCalledWith("chat", expect.any(AbortSignal));
    const options = screen.getAllByRole("option");
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(options[0]).toHaveTextContent("chat-thread.tsxapps/web");
    expect(input).toHaveAttribute("aria-activedescendant", options[0]?.id);
    expect(input).toHaveAttribute("aria-controls", list.id);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
    // Enter picks the file instead of sending.
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("Compare @apps/web/chat-tool-row.tsx ");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("Compare @apps/web/chat-tool-row.tsx");
  });

  test("esc closes the picker and keeps the text; the same mention stays closed while typing", async () => {
    const { input } = renderComposer();
    fireEvent.change(input, { target: { value: "@ch" } });
    await screen.findByRole("listbox");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(input.value).toBe("@ch");
    fireEvent.change(input, { target: { value: "@chat" } });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  test("@ alone lists the agent's folder; picking a folder keeps the mention open to list what is inside", async () => {
    const searchFiles = vi.fn(async (query: string) =>
      query === ""
        ? [{ mention: "apps/", folder: true as const, name: "apps/", dir: "" }]
        : [{ mention: "apps/web.ts", name: "web.ts", dir: "apps" }],
    );
    render(<ChatComposer onSend={vi.fn()} searchFiles={searchFiles} />);
    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message claude" });
    fireEvent.change(input, { target: { value: "@" } });
    await screen.findByRole("listbox", { name: "Files" });
    expect(searchFiles).toHaveBeenCalledWith("", expect.any(AbortSignal));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("@apps/");
    // The folder above is not offered again while the one picked loads.
    expect(screen.queryByRole("option", { name: "apps/" })).toBeNull();
    await screen.findByRole("option", { name: /web\.ts/ });
    expect(searchFiles).toHaveBeenLastCalledWith("apps/", expect.any(AbortSignal));
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input.value).toBe("@apps/web.ts ");
  });

  test("treats @ inside a word, and @ without a search, as plain text", async () => {
    const { searchFiles, input } = renderComposer();
    fireEvent.change(input, { target: { value: "me@example" } });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(searchFiles).not.toHaveBeenCalled();
    render(<ChatComposer onSend={vi.fn()} />);
    const plain = screen.getAllByRole("textbox", { name: "Message claude" })[1]!;
    fireEvent.change(plain, { target: { value: "@chat" } });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(plain).not.toHaveAttribute("aria-autocomplete");
  });
});

describe("ChatComposer images", () => {
  beforeEach(() => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:sigo-test");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue(undefined);
  });

  const png = () => new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });

  function renderWithImages() {
    let finish: (text: string | undefined) => void = () => undefined;
    const signals: AbortSignal[] = [];
    const attachImage = vi.fn(
      (_image: Blob, signal: AbortSignal) =>
        new Promise<string | undefined>((resolve) => {
          signals.push(signal);
          finish = resolve;
        }),
    );
    const onSend = vi.fn();
    render(
      <ChatComposer
        onSend={onSend}
        attachImage={attachImage}
        searchFiles={vi.fn(async () => [])}
      />,
    );
    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message claude" });
    return {
      input,
      onSend,
      attachImage,
      signals,
      finish: async (text?: string) => {
        await act(async () => finish(text));
      },
    };
  }

  test("a pasted image uploads as a thumbnail; Send waits for it, then puts its path before the text", async () => {
    const { input, onSend, attachImage, finish } = renderWithImages();
    fireEvent.paste(input, { clipboardData: { files: [png()] } });
    expect(attachImage).toHaveBeenCalledOnce();
    expect(screen.getByRole("group", { name: "1 image attached" })).toBeVisible();
    expect(screen.getByRole("img", { name: "Pasted image 1, uploading" })).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(/^Uploading 1 image$/);
    fireEvent.change(input, { target: { value: "fix this" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Uploading 1 image. It is sent when that is done.",
    );
    // Pressing again while it waits does not send the image a second time.
    fireEvent.keyDown(input, { key: "Enter" });
    await finish("'/tmp/sigo-chat.png'");
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("'/tmp/sigo-chat.png' fix this"));
    expect(onSend).toHaveBeenCalledOnce();
    expect(screen.queryByRole("group", { name: /attached/ })).toBeNull();
    expect(input.value).toBe("");
  });

  test("removing an image cancels its upload, and a failed upload leaves the composer", async () => {
    const { input, signals, finish } = renderWithImages();
    fireEvent.paste(input, { clipboardData: { files: [png()] } });
    fireEvent.click(screen.getByRole("button", { name: "Remove image 1" }));
    expect(signals[0]?.aborted).toBe(true);
    expect(screen.queryByRole("img")).toBeNull();
    fireEvent.paste(input, { clipboardData: { files: [png()] } });
    await finish(undefined);
    expect(screen.queryByRole("img")).toBeNull();
  });

  test("a message waiting for an image that fails comes back instead of going out without it", async () => {
    const { input, onSend, finish } = renderWithImages();
    fireEvent.paste(input, { clipboardData: { files: [png()] } });
    fireEvent.change(input, { target: { value: "what is wrong here?" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("");
    await finish(undefined);
    await waitFor(() => expect(input.value).toBe("what is wrong here?"));
    expect(onSend).not.toHaveBeenCalled();
  });

  test("a message goes out without an image the user removed while it waited", async () => {
    const { input, onSend, finish } = renderWithImages();
    fireEvent.paste(input, { clipboardData: { files: [png()] } });
    fireEvent.change(input, { target: { value: "never mind the picture" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Remove image 1" }));
    await finish("'/tmp/late.png'");
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("never mind the picture"));
  });

  test("Enter that ends a composition does not send, also when only its key code says so", () => {
    const { input, onSend } = renderWithImages();
    fireEvent.change(input, { target: { value: "\u4f60\u597d" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    expect(onSend).toHaveBeenCalledExactlyOnceWith("\u4f60\u597d");
  });

  test("clicking a thumbnail opens the image full size, and Esc closes it", async () => {
    const { input, finish } = renderWithImages();
    fireEvent.paste(input, { clipboardData: { files: [png()] } });
    await finish("'/tmp/sigo-chat.png'");
    fireEvent.click(screen.getByRole("button", { name: "Preview image 1" }));
    const dialog = screen.getByRole("dialog", { name: "Pasted image 1" });
    expect(within(dialog).getByRole("img", { name: "Pasted image 1, full size" })).toBeVisible();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("img", { name: "Pasted image 1" })).toBeVisible();
  });

  test("text and other files paste as usual", () => {
    const { input, attachImage } = renderWithImages();
    const pdf = new File(["%PDF"], "a.pdf", { type: "application/pdf" });
    const event = fireEvent.paste(input, { clipboardData: { files: [pdf], getData: () => "" } });
    expect(event).toBe(true);
    expect(attachImage).not.toHaveBeenCalled();
  });

  test("+ offers images and a file reference; Reference a file puts an @ at the caret", async () => {
    const user = userEvent.setup();
    const { input } = renderWithImages();
    fireEvent.change(input, { target: { value: "look at" } });
    await user.click(screen.getByRole("button", { name: "Add image or file" }));
    expect(screen.getByRole("menuitem", { name: "Attach image…" })).toBeVisible();
    await user.click(screen.getByRole("menuitem", { name: "Reference a file" }));
    expect(input.value).toBe("look at @");
    await waitFor(() => expect(input).toHaveFocus());
  });

  test("has no + when it can neither take images nor search files", () => {
    render(<ChatComposer onSend={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Add image or file" })).toBeNull();
  });
});

describe("ChatComposer long pastes", () => {
  test("a long paste stands in the draft as [Pasted text #n] and goes out in full", () => {
    const { onSend, input } = renderComposer();
    const log = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n");
    fireEvent.change(input, { target: { value: "Why does this fail? " } });
    input.setSelectionRange(20, 20);
    const pasted = fireEvent.paste(input, { clipboardData: { files: [], getData: () => log } });
    expect(pasted).toBe(false);
    expect(input.value).toBe("Why does this fail? [Pasted text #1 +12 lines]");
    const wide = "x".repeat(900);
    fireEvent.paste(input, { clipboardData: { files: [], getData: () => wide } });
    expect(input.value).toContain("[Pasted text #2 900 chars]");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith(`Why does this fail? ${log}${wide}`);
  });

  test("a short paste goes into the draft as it is", () => {
    const { input } = renderComposer();
    const pasted = fireEvent.paste(input, { clipboardData: { files: [], getData: () => "a\nb" } });
    expect(pasted).toBe(true);
  });
});

describe("ChatComposer draftSlot", () => {
  const drafts = createChatDrafts();
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message claude" });

  test("a draft and its long pastes come back when a composer for the same conversation mounts again", () => {
    const onSend = vi.fn();
    const first = render(<ChatComposer onSend={onSend} draftSlot={drafts.slot("pane-a")} />);
    const log = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n");
    fireEvent.change(field(), { target: { value: "See " } });
    field().setSelectionRange(4, 4);
    fireEvent.paste(field(), { clipboardData: { files: [], getData: () => log } });
    first.unmount();

    // Another conversation starts empty.
    const other = render(<ChatComposer onSend={onSend} draftSlot={drafts.slot("pane-b")} />);
    expect(field().value).toBe("");
    other.unmount();

    render(<ChatComposer onSend={onSend} draftSlot={drafts.slot("pane-a")} />);
    expect(field().value).toBe("See [Pasted text #1 +12 lines]");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith(`See ${log}`);
  });

  test("an uploaded image stays with the draft; one still uploading starts again", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:sigo-kept");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockReturnValue(undefined);
    const uploads: ((text: string) => void)[] = [];
    const signals: AbortSignal[] = [];
    const attachImage = vi.fn(
      (_image: Blob, signal: AbortSignal) =>
        new Promise<string | undefined>((resolve) => {
          signals.push(signal);
          uploads.push(resolve);
        }),
    );
    const png = () => new File([new Uint8Array([1])], "shot.png", { type: "image/png" });
    const first = render(
      <ChatComposer
        onSend={vi.fn()}
        attachImage={attachImage}
        draftSlot={drafts.slot("pane-images")}
      />,
    );
    fireEvent.paste(field(), { clipboardData: { files: [png()] } });
    await act(async () => uploads[0]?.("'/tmp/kept.png'"));
    fireEvent.paste(field(), { clipboardData: { files: [png()] } });
    first.unmount();
    expect(signals[0]?.aborted).toBe(false);
    expect(signals[1]?.aborted).toBe(true);
    expect(revoke).not.toHaveBeenCalled();

    const onSend = vi.fn();
    render(
      <ChatComposer
        onSend={onSend}
        attachImage={attachImage}
        draftSlot={drafts.slot("pane-images")}
      />,
    );
    expect(screen.getByRole("group", { name: "2 images attached" })).toBeVisible();
    expect(attachImage).toHaveBeenCalledTimes(3);
    fireEvent.keyDown(field(), { key: "Enter" });
    await act(async () => uploads[2]?.("'/tmp/again.png'"));
    await waitFor(() =>
      expect(onSend).toHaveBeenCalledExactlyOnceWith("'/tmp/kept.png' '/tmp/again.png'"),
    );
  });

  test("leaving while a message waits for its image holds the message and gives all of it back once", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:sigo-held");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue(undefined);
    const slot = drafts.slot("pane-held");
    const onSend = vi.fn(async () => true);
    const png = () => new File([new Uint8Array([1])], "shot.png", { type: "image/png" });
    let finish: (path: string) => void = () => undefined;
    const uploading = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)));
    const attachImage = vi.fn<(image: Blob, signal: AbortSignal) => Promise<string | undefined>>();
    attachImage.mockResolvedValueOnce("'/tmp/1.png'").mockImplementation(uploading);
    const composer = () => (
      <ChatComposer onSend={onSend} attachImage={attachImage} draftSlot={slot} />
    );
    const first = render(composer());
    fireEvent.paste(field(), { clipboardData: { files: [png()] } });
    await act(async () => undefined);
    fireEvent.paste(field(), { clipboardData: { files: [png()] } });
    fireEvent.change(field(), { target: { value: "compare these two" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    first.unmount();
    // The upload that was cut off ends late, as an upload that nobody waits for.
    await act(async () => finish("'/tmp/late.png'"));
    expect(onSend).not.toHaveBeenCalled();
    expect(slot.notice()?.title).toBe("Your message was not sent");

    const second = render(composer());
    expect(field().value).toBe("compare these two");
    expect(screen.getByRole("group", { name: "2 images attached" })).toBeVisible();
    second.unmount();
    render(composer());
    expect(field().value).toBe("compare these two");
    fireEvent.keyDown(field(), { key: "Enter" });
    await act(async () => finish("'/tmp/2.png'"));
    expect(onSend).toHaveBeenCalledExactlyOnceWith("'/tmp/1.png' '/tmp/2.png' compare these two");
  });

  test("an image removed while its message waits stays out of it, uploaded or not", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:sigo-removed");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue(undefined);
    const uploads: ((path: string) => void)[] = [];
    const attachImage = () => new Promise<string>((resolve) => uploads.push(resolve));
    const onSend = vi.fn(async () => true);
    render(<ChatComposer onSend={onSend} attachImage={attachImage} />);
    const files = [1, 2].map(() => new File(["x"], "shot.png", { type: "image/png" }));
    fireEvent.paste(field(), { clipboardData: { files } });
    await act(async () => uploads[0]?.("'/tmp/1.png'"));
    fireEvent.change(field(), { target: { value: "look" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    fireEvent.click(screen.getAllByRole("button", { name: /^Remove/ })[0]!);
    await act(async () => uploads[1]?.("'/tmp/2.png'"));
    expect(onSend).toHaveBeenCalledExactlyOnceWith("'/tmp/2.png' look");
  });

  test("a sent draft is not kept", () => {
    const first = render(<ChatComposer onSend={vi.fn()} draftSlot={drafts.slot("pane-sent")} />);
    fireEvent.change(field(), { target: { value: "hello" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    first.unmount();
    render(<ChatComposer onSend={vi.fn()} draftSlot={drafts.slot("pane-sent")} />);
    expect(field().value).toBe("");
  });

  test.each(["hello", "/model"])(
    "%s leaves the draft also when Send closes Chat at once",
    (text) => {
      const slot = drafts.slot("pane-closed");
      function Page() {
        const [open, setOpen] = useState(true);
        return open && <ChatComposer onSend={vi.fn(() => setOpen(false))} draftSlot={slot} />;
      }
      const page = render(<Page />);
      fireEvent.change(field(), { target: { value: text } });
      fireEvent.keyDown(field(), { key: "Enter" });
      expect(screen.queryByRole("textbox")).toBeNull();
      page.unmount();
      expect(slot.read()).toBeUndefined();
    },
  );

  test("a message that did not go out comes back after its composer left the screen", async () => {
    let refuse: (sent: boolean) => void = () => undefined;
    const onSend = vi.fn(() => new Promise<boolean>((resolve) => (refuse = resolve)));
    const first = render(<ChatComposer onSend={onSend} draftSlot={drafts.slot("pane-back")} />);
    fireEvent.change(field(), { target: { value: "hello" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    first.unmount();
    await act(async () => refuse(false));
    const second = render(<ChatComposer onSend={onSend} draftSlot={drafts.slot("pane-back")} />);
    expect(field().value).toBe("hello");

    // The next composer is on screen already when the answer comes.
    fireEvent.keyDown(field(), { key: "Enter" });
    second.unmount();
    render(<ChatComposer onSend={onSend} draftSlot={drafts.slot("pane-back")} />);
    fireEvent.change(field(), { target: { value: "and then" } });
    await act(async () => refuse(false));
    expect(field().value).toBe("hello\nand then");
  });

  test("signing out leaves no draft, not even one that comes back later", async () => {
    let refuse: (sent: boolean) => void = () => undefined;
    const onSend = vi.fn(() => new Promise<boolean>((resolve) => (refuse = resolve)));
    const account = createChatDrafts();
    const first = render(<ChatComposer onSend={onSend} draftSlot={account.slot("a")} />);
    fireEvent.change(field(), { target: { value: "secret plan" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    fireEvent.change(field(), { target: { value: "more" } });
    first.unmount();
    account.dispose();
    await act(async () => refuse(false));
    render(<ChatComposer onSend={onSend} draftSlot={account.slot("a")} />);
    expect(field().value).toBe("");
  });
});

describe("ChatComposer / commands", () => {
  const COMMANDS: ChatCommand[] = [
    { name: "clear", description: "Start a new conversation" },
    { name: "compact", description: "Summarize the conversation to free up context" },
    { name: "model", description: "Choose the model", terminal: true },
    { name: "ship-it", description: "Commit and push" },
  ];

  function renderWithCommands() {
    const onSend = vi.fn();
    const onTerminal = vi.fn();
    const listCommands = vi.fn(async () => COMMANDS);
    render(<ChatComposer onSend={onSend} onTerminal={onTerminal} listCommands={listCommands} />);
    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message claude" });
    return { onSend, onTerminal, listCommands, input };
  }

  test("/ lists the agent's commands; typing narrows them, names starting with it first", async () => {
    const { input, listCommands } = renderWithCommands();
    fireEvent.change(input, { target: { value: "/" } });
    const list = await screen.findByRole("listbox", { name: "Commands" });
    expect(listCommands).toHaveBeenCalledOnce();
    expect(screen.getAllByRole("option")).toHaveLength(4);
    expect(input).toHaveAttribute("aria-controls", list.id);
    fireEvent.change(input, { target: { value: "/co" } });
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "/compactSummarize the conversation to free up context",
    ]);
    fireEvent.change(input, { target: { value: "/it" } });
    expect(screen.getByRole("option")).toHaveTextContent("/ship-it");
  });

  test("Enter runs the selected command; one that opens a dialog brings up the terminal", async () => {
    const { input, onSend, onTerminal } = renderWithCommands();
    fireEvent.change(input, { target: { value: "/cl" } });
    await screen.findByRole("option", { name: /clear/ });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("/clear");
    expect(onTerminal).not.toHaveBeenCalled();
    expect(input.value).toBe("");
    fireEvent.change(input, { target: { value: "/mo" } });
    expect(await screen.findByRole("option", { name: /opens in Terminal/ })).toBeVisible();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).toHaveBeenLastCalledWith("/model");
    expect(onTerminal).toHaveBeenCalledOnce();
  });

  test("Tab completes the command for arguments; esc closes the menu and keeps the text", async () => {
    const { input, onSend } = renderWithCommands();
    fireEvent.change(input, { target: { value: "/comp" } });
    await screen.findByRole("listbox", { name: "Commands" });
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input.value).toBe("/compact ");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "/c" } });
    await screen.findByRole("listbox", { name: "Commands" });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(input.value).toBe("/c");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("/c");
  });

  test("a command that takes input shows its hint, and Enter completes it so the input can follow (SIGO-512)", async () => {
    const onSend = vi.fn();
    const listCommands = vi.fn(async () => [
      { name: "review", description: "Review the changes", hint: "what to review" },
    ]);
    render(<ChatComposer onSend={onSend} listCommands={listCommands} />);
    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message claude" });
    fireEvent.change(input, { target: { value: "/re" } });
    expect(await screen.findByRole("option")).toHaveTextContent(
      "/review what to reviewReview the changes",
    );
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    expect(input.value).toBe("/review ");
  });

  test("/ in the middle of a message is plain text", async () => {
    const { input, listCommands } = renderWithCommands();
    fireEvent.change(input, { target: { value: "see a/b and /x" } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(listCommands).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

describe("ChatComposer Stop (decision 0108)", () => {
  test("while the agent works, an empty draft offers Stop in the Send slot; typing brings Send back", async () => {
    let finish: () => void = () => undefined;
    const onStop = vi.fn(
      () => new Promise<undefined>((resolve) => (finish = () => resolve(undefined))),
    );
    const onSend = vi.fn();
    render(<ChatComposer onSend={onSend} onStop={onStop} />);
    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message claude" });
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    fireEvent.change(input, { target: { value: "also check the docs" } });
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStop).toHaveBeenCalledOnce();
    // One Stop at a time: the slot waits until core answers.
    const stopping = screen.getByRole("button", { name: "Stopping" });
    expect(stopping).toBeDisabled();
    await act(async () => finish());
    expect(screen.getByRole("button", { name: "Stop" })).toBeEnabled();
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe("ChatComposer agent settings (decision 0109)", () => {
  const SETTINGS = [
    {
      id: "model",
      name: "Model",
      category: "model",
      value: "gemini-4-neon",
      choices: [
        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
        { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", description: "Faster" },
      ],
    },
    {
      id: "mode",
      name: "Mode",
      value: "default",
      choices: [
        { value: "default", name: "Default" },
        { value: "plan", name: "Plan" },
      ],
    },
  ];

  test("shows one selector per setting the agent reports, with its current choice, and switches it", async () => {
    const user = userEvent.setup();
    const onSetting = vi.fn();
    render(<ChatComposer onSend={vi.fn()} settings={SETTINGS} onSetting={onSetting} />);
    const model = screen.getByRole("button", { name: "Model: Gemini 4 Neon" });
    expect(screen.getByRole("button", { name: "Mode: Default" })).toBeVisible();
    await user.click(model);
    expect(screen.getByRole("menuitemradio", { name: "Gemini 4 Neon" })).toBeChecked();
    // A choice's description shows under its name.
    expect(screen.getByText("Faster")).toBeVisible();
    await user.click(screen.getByRole("menuitemradio", { name: /Gemini 4 Hydrogen/ }));
    expect(onSetting).toHaveBeenCalledExactlyOnceWith("model", "gemini-4-hydrogen");
    // The owner shows the choice at once; the selector never waits on the agent (decision 0120).
    expect(model).toBeEnabled();
  });

  test("draws Claude Code's and Codex's settings as the agent words them, under the box (decisions 0114, 0119)", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn(async () => true);
    const onTerminal = vi.fn();
    render(
      <ChatComposer
        onSend={onSend}
        onTerminal={onTerminal}
        onSetting={vi.fn(async () => undefined)}
        settings={[
          {
            id: "model",
            name: "Model",
            value: "opus",
            label: "Opus 5.5",
            note: "Claude Code also keeps this as its default for new sessions",
            more: { name: "More models in terminal", command: "model" },
            choices: [
              { value: "default", name: "Default", description: "Use the default model" },
              { value: "opus", name: "Opus", description: "Most capable for ambitious work" },
            ],
          },
          {
            id: "permissions",
            name: "Permissions",
            value: ":workspace",
            choices: [
              { value: ":full-access", name: "Full Access", danger: true },
              { value: ":workspace", name: "Default" },
            ],
          },
        ]}
      />,
    );
    const settings = screen.getByRole("group", { name: "claude settings" });
    // The row sits under the box, not in it.
    expect(settings.closest("[data-slot='chat-composer-box']")).toBeNull();
    // The selector says which model, the menu checks its family.
    await user.click(screen.getByRole("button", { name: "Model: Opus 5.5" }));
    expect(screen.getByRole("menuitemradio", { name: /^Opus/ })).toBeChecked();
    expect(
      screen.getByText("Claude Code also keeps this as its default for new sessions"),
    ).toBeVisible();
    // More models runs the agent's own picker in the terminal.
    await user.click(screen.getByRole("menuitem", { name: "More models in terminal" }));
    expect(onSend).toHaveBeenCalledExactlyOnceWith("/model");
    expect(onTerminal).toHaveBeenCalledOnce();
    // A dangerous choice comes last, after a rule, but is a choice, not an action: no danger colour (decision 0166).
    await user.click(screen.getByRole("button", { name: "Permissions: Default" }));
    const names = screen.getAllByRole("menuitemradio").map((item) => item.textContent);
    expect(names).toEqual(["Default", "Full Access"]);
    expect(screen.getByText("Full Access")).not.toHaveClass("text-danger");
  });

  test("takes a choice while the agent works and says it switches once the agent is idle (decision 0120)", async () => {
    const user = userEvent.setup();
    const onSetting = vi.fn(async () => undefined);
    render(
      <ChatComposer
        agentName="Claude Code"
        onSend={vi.fn()}
        onStop={vi.fn(async () => undefined)}
        settings={SETTINGS}
        onSetting={onSetting}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Model: Gemini 4 Neon" }));
    expect(screen.getByText("Switches when Claude Code is idle")).toBeVisible();
    await user.click(screen.getAllByRole("menuitemradio").at(-1)!);
    expect(onSetting).toHaveBeenCalledOnce();
  });

  test("shows the agent's usage as a ring named with both windows, and its card on hover", async () => {
    const user = userEvent.setup();
    render(
      <ChatComposer
        onSend={vi.fn()}
        usage={{
          updated: "Updated 2 min ago",
          windows: [
            { name: "5-hour limit", short: "5-hour", usedPercent: 34, resets: "Resets 3:40 PM" },
            { name: "Weekly limit", short: "weekly", usedPercent: 12.4 },
          ],
        }}
      />,
    );
    const ring = screen.getByRole("button", { name: "Usage: 5-hour 34%, weekly 12%" });
    await user.hover(ring);
    const card = await screen.findByRole("tooltip");
    expect(card).toHaveTextContent("Updated 2 min ago");
    expect(card).toHaveTextContent("Resets 3:40 PM");
  });

  test("shows no selectors when the agent reports no settings", () => {
    render(<ChatComposer onSend={vi.fn()} settings={[]} onSetting={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /:/ })).toBeNull();
  });
});

describe("ChatComposer focus", () => {
  test("a press anywhere in the box focuses the text, while its buttons keep their own press", async () => {
    const { input } = renderComposer();
    const box = input.closest<HTMLElement>("[data-slot='chat-composer-box']");
    if (!box) throw new Error("composer box missing");
    const toolbarGap = screen.getByRole("button", { name: "Send" }).parentElement;
    if (!toolbarGap) throw new Error("row missing");

    expect(fireEvent.mouseDown(box)).toBe(false);
    expect(input).toHaveFocus();

    input.blur();
    fireEvent.mouseDown(toolbarGap);
    expect(input).toHaveFocus();

    input.blur();
    // A button's press is left alone: it is not cancelled and does not pull focus into the text.
    expect(fireEvent.mouseDown(screen.getByRole("button", { name: "Send" }))).toBe(true);
    expect(input).not.toHaveFocus();
  });
});

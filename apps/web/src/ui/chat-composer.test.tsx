import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { ChatComposer, type ChatFileMatch } from "./chat-composer.tsx";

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
    expect(screen.getByRole("status")).toHaveTextContent(
      "Uploading 1 image · sends when it finishes",
    );
    fireEvent.change(input, { target: { value: "fix this" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    await finish("'/tmp/sigo-chat.png'");
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("'/tmp/sigo-chat.png' fix this"));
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

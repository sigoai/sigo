import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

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

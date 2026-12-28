import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { MessageComposer } from "./message-composer.tsx";

describe("MessageComposer", () => {
  test("Enter sends trimmed draft and clears; Shift+Enter and IME composition do not send", () => {
    const onSend = vi.fn();
    render(<MessageComposer name="Iris" onSend={onSend} />);
    const input = screen.getByLabelText("Message Iris");
    fireEvent.change(input, { target: { value: "  Show me once fixed  " } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("Show me once fixed");
    expect(input).toHaveValue("");
  });

  test("ignores blank draft; renders the attach button only when its callback is provided", () => {
    const onSend = vi.fn();
    const onAttach = vi.fn();
    const { rerender } = render(<MessageComposer name="Iris" onSend={onSend} />);
    expect(screen.queryByRole("button", { name: "Add attachment" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSend).not.toHaveBeenCalled();

    rerender(<MessageComposer name="Iris" onSend={onSend} onAttach={onAttach} />);
    fireEvent.click(screen.getByRole("button", { name: "Add attachment" }));
    expect(onAttach).toHaveBeenCalledOnce();
  });

  test("disables input and send button when disabled", () => {
    const onSend = vi.fn();
    render(<MessageComposer name="Iris" onSend={onSend} disabled />);
    expect(screen.getByLabelText("Message Iris")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  test("sendDisabled keeps the draft editable but neither Send nor Enter sends it", () => {
    const onSend = vi.fn();
    render(<MessageComposer name="Iris" onSend={onSend} sendDisabled />);
    const input = screen.getByLabelText("Message Iris");
    expect(input).toBeEnabled();
    fireEvent.change(input, { target: { value: "Keep this draft" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(onSend).not.toHaveBeenCalled();
    expect(input).toHaveValue("Keep this draft");
  });

  test("ticked answers leave with Send, also without a word", () => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    render(<MessageComposer name="Iris" ticked={2} onSend={onSend} onStop={onStop} />);
    expect(screen.queryByRole("button", { name: "Stop Iris" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send 2 answers" }));
    expect(onSend).toHaveBeenCalledExactlyOnceWith("");
  });

  test("says what the words are for, and the cross gives the field back", () => {
    const onClear = vi.fn();
    render(
      <MessageComposer
        name="Iris"
        about={{ text: "Changes to Fix Safari", clear: "Write to Iris instead", onClear }}
        onSend={vi.fn()}
      />,
    );
    expect(screen.getByText("Changes to Fix Safari")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Write to Iris instead" }));
    expect(onClear).toHaveBeenCalledOnce();
  });
});

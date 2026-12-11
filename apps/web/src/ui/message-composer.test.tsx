import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { MessageComposer } from "./message-composer.tsx";

describe("MessageComposer", () => {
  test("Enter sends trimmed draft and clears; Shift+Enter and IME composition do not send", () => {
    const onSend = vi.fn();
    render(<MessageComposer label="Message Iris" onSend={onSend} />);
    const input = screen.getByLabelText("Message Iris");
    fireEvent.change(input, { target: { value: "  Show me once fixed  " } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("Show me once fixed");
    expect(input).toHaveValue("");
  });

  test("ignores blank draft; renders attach and voice buttons only when callbacks are provided", () => {
    const onSend = vi.fn();
    const onAttach = vi.fn();
    const { rerender } = render(<MessageComposer label="Message" onSend={onSend} />);
    expect(screen.queryByRole("button", { name: "Add attachment" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Hold to speak" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSend).not.toHaveBeenCalled();

    rerender(
      <MessageComposer label="Message" onSend={onSend} onAttach={onAttach} onVoice={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add attachment" }));
    expect(onAttach).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Hold to speak" })).toBeInTheDocument();
  });

  test("disables input and send button when disabled", () => {
    const onSend = vi.fn();
    render(<MessageComposer label="Message" onSend={onSend} disabled />);
    expect(screen.getByLabelText("Message")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  test("sendDisabled keeps the draft editable but neither Send nor Enter sends it", () => {
    const onSend = vi.fn();
    render(<MessageComposer label="Message" onSend={onSend} sendDisabled />);
    const input = screen.getByLabelText("Message");
    expect(input).toBeEnabled();
    fireEvent.change(input, { target: { value: "Keep this draft" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(onSend).not.toHaveBeenCalled();
    expect(input).toHaveValue("Keep this draft");
  });
});

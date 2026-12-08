import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { RequestCard } from "./request-card.tsx";

const minute = 60_000;

describe("RequestCard", () => {
  test("keys mode: computes wait time, provides accessible labels, and highlights no key", () => {
    const onKey = vi.fn();
    const onTerminal = vi.fn();
    render(
      <RequestCard
        waitedSince={0}
        now={4 * minute + 10_000}
        question='Mark them as "unverified items" and advance to done?'
        others={1}
        onKey={onKey}
        onTerminal={onTerminal}
      />,
    );
    const card = screen.getByRole("region", { name: "Waiting for reply" });
    expect(card).toHaveAttribute("data-request-mode", "keys");
    expect(card).toHaveTextContent("Waiting for reply · 4 min");
    expect(card).toHaveTextContent("1 more needs you");
    const kbd = screen.getByText("⌘J");
    expect(kbd.tagName).toBe("KBD");
    expect(kbd).toHaveClass("rounded-capsule", "bg-fill-regular");
    expect(card).toHaveTextContent("Keys go directly to the terminal");

    for (const [name, key] of [
      ["Send key 1", "1"],
      ["Send key 2", "2"],
      ["Send key 3", "3"],
      ["Send Enter", "enter"],
      ["Send Esc", "escape"],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(onKey).toHaveBeenLastCalledWith(key);
    }
    expect(card.querySelector("[aria-pressed='true'], [aria-selected='true']")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Handle in terminal" }));
    expect(onTerminal).toHaveBeenCalledOnce();
  });

  test("options mode: renders option rows and sends the selected option key", () => {
    const onKey = vi.fn();
    render(
      <RequestCard
        waitedSince={0}
        now={30_000}
        question="Next step?"
        others={0}
        options={[
          { key: "1", text: "Mark as unverified, advance to done" },
          { key: "2", text: "Wait for me to finish testing on Android" },
        ]}
        onKey={onKey}
        onTerminal={vi.fn()}
      />,
    );
    const card = screen.getByRole("region", { name: "Waiting for reply" });
    expect(card).toHaveAttribute("data-request-mode", "options");
    expect(card).toHaveTextContent("Waiting for reply · just now");
    expect(card).not.toHaveTextContent("more need");
    expect(screen.queryByRole("button", { name: "Send Enter" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Handle in terminal" })).toBeNull();

    const optionsGroup = screen.getByRole("group", { name: "Options" });
    expect(optionsGroup).toBeInTheDocument();

    const optionButton = screen.getByRole("button", {
      name: "2 Wait for me to finish testing on Android",
    });
    expect(optionButton).toHaveClass("h-8", "rounded-capsule", "bg-surface-popover", "shadow-rest");
    fireEvent.click(optionButton);
    expect(onKey).toHaveBeenCalledWith("2");
  });

  test("pluralizes remaining waiting count when more than one other terminal waits", () => {
    render(
      <RequestCard
        waitedSince={0}
        now={2 * 60 * minute}
        question="Continue?"
        others={3}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    const card = screen.getByRole("region", { name: "Waiting for reply" });
    expect(card).toHaveTextContent("Waiting for reply · 2 hr");
    expect(card).toHaveTextContent("3 more need you");
  });
});

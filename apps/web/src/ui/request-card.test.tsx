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
      ["Send Esc", "esc"],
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

  test("a permission request shows the tool it asks about opened to the change (decision 0106)", () => {
    render(
      <RequestCard
        waitedSince={0}
        now={0}
        question="Allow Write hello.txt?"
        others={0}
        options={[
          { key: "1", text: "Allow" },
          { key: "2", text: "Deny" },
        ]}
        tool={{
          id: "t1",
          kind: "edit",
          label: "Edit",
          summary: "hello.txt",
          counts: { added: 1, removed: 0 },
          defaultExpanded: true,
          block: {
            label: "Changes",
            lines: [{ num: "1", sign: "+", parts: [{ text: "hello" }] }],
          },
        }}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    const card = screen.getByRole("region", { name: "Waiting for reply" });
    expect(card).toHaveTextContent("hello.txt");
    expect(screen.getByLabelText("Changes")).toHaveTextContent("hello");
    expect(screen.getByRole("button", { name: "1 Allow" })).toBeInTheDocument();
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

  test("settled elsewhere: neutral card says who answered and what, with nothing left to press", () => {
    const onKey = vi.fn();
    const { rerender } = render(
      <RequestCard
        waitedSince={0}
        now={minute}
        question="Push now?"
        others={2}
        settled={{ device: "iPhone", answer: { key: "esc" } }}
        onKey={onKey}
        onTerminal={vi.fn()}
      />,
    );
    const card = screen.getByRole("region", { name: "Answered" });
    expect(card).toHaveClass("bg-fill-faint", "ring-line-hair");
    expect(screen.getByRole("status")).toHaveTextContent("Answered on iPhone · just now");
    expect(card).toHaveTextContent("Push now?");
    expect(card).toHaveTextContent("esc");
    expect(card).not.toHaveTextContent("more need you");
    expect(screen.queryAllByRole("button")).toHaveLength(0);

    rerender(
      <RequestCard
        waitedSince={0}
        now={minute}
        question="Pick one"
        others={0}
        options={[{ key: "2", text: "Wait for me" }]}
        settled={{ device: null }}
        onKey={onKey}
        onTerminal={vi.fn()}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Answered in the terminal");
    expect(screen.queryByText("Wait for me")).toBeNull();
  });

  test("settled with an option key shows the option's text", () => {
    render(
      <RequestCard
        waitedSince={null}
        now={0}
        question="Pick one"
        others={0}
        options={[{ key: "2", text: "Wait for me" }]}
        settled={{ device: "Pixel", answer: { key: "2" } }}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    expect(screen.getByRole("region", { name: "Answered" })).toHaveTextContent("2Wait for me");
  });
});

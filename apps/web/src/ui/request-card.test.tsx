import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
        onKey={onKey}
        onTerminal={onTerminal}
      />,
    );
    const card = screen.getByRole("region", { name: "Waiting for reply" });
    expect(card).toHaveAttribute("data-request-mode", "keys");
    expect(card).toHaveTextContent("Waiting for reply · 4 min");
    // Desktop leaves the count of other waiting terminals to the sidebar and Inbox (decision 0116).
    expect(card).not.toHaveTextContent("more need");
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

    fireEvent.click(screen.getByRole("button", { name: "Open in terminal" }));
    expect(onTerminal).toHaveBeenCalledOnce();
  });

  test("keys mode shows the terminal's last lines without blank lines at either end", () => {
    render(
      <RequestCard
        waitedSince={null}
        now={0}
        question="Action Required"
        tail={["", "Run mkdir -p /tmp/x?", "  1. Yes, proceed", "  2. No", "", ""]}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Terminal").textContent).toBe(
      "Run mkdir -p /tmp/x?\n  1. Yes, proceed\n  2. No",
    );
  });

  test("options mode: one row per option, none standing out, and a press sends its key", () => {
    const onKey = vi.fn();
    render(
      <RequestCard
        waitedSince={0}
        now={30_000}
        question="Next step?"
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
    expect(screen.queryByRole("button", { name: "Send Enter" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open in terminal" })).toBeNull();

    const [first, second] = screen.getAllByRole("button");
    expect(first).toHaveAccessibleName("1 Mark as unverified, advance to done");
    expect(first).toHaveAttribute("tabindex", "0");
    expect(second).toHaveAttribute("tabindex", "-1");
    expect(first?.className).toBe(second?.className);
    fireEvent.click(
      screen.getByRole("button", { name: "2 Wait for me to finish testing on Android" }),
    );
    expect(onKey).toHaveBeenCalledWith("2");
  });

  test("options mode: arrows move the focus around the rows and 1-9 pick the nth option", () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(1_000);
    const onKey = vi.fn();
    render(
      <RequestCard
        waitedSince={0}
        now={0}
        question="Next step?"
        options={[
          { key: "1", text: "Advance" },
          { key: "2", text: "Wait" },
        ]}
        onKey={onKey}
        onTerminal={vi.fn()}
      />,
    );
    const [first, second] = screen.getAllByRole("button");
    first?.focus();
    fireEvent.keyDown(first!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(second);
    expect(second).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(second!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second!, { key: "1" });
    expect(onKey).not.toHaveBeenCalled(); // Meant for what was here before (rule A6).
    clock.mockReturnValue(1_600);
    fireEvent.keyDown(second!, { key: "1", repeat: true });
    expect(onKey).not.toHaveBeenCalled();
    fireEvent.keyDown(second!, { key: "1" });
    expect(onKey).toHaveBeenCalledExactlyOnceWith("1");
    fireEvent.keyDown(second!, { key: "9" });
    expect(onKey).toHaveBeenCalledOnce();
    clock.mockRestore();
  });

  test("Enter picks an option only after the arrows moved to it (rule A6)", async () => {
    const user = userEvent.setup();
    const onKey = vi.fn();
    render(
      <RequestCard
        waitedSince={0}
        now={0}
        question="Next step?"
        options={[
          { key: "1", text: "Advance" },
          { key: "2", text: "Wait" },
        ]}
        onKey={onKey}
        onTerminal={vi.fn()}
      />,
    );
    await user.tab();
    await user.keyboard("{Enter}");
    expect(onKey).not.toHaveBeenCalled();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onKey).toHaveBeenCalledExactlyOnceWith("2");
  });

  test("a digit picks the option with that key, never one answered by esc in its place (decision 0131)", () => {
    const onKey = vi.fn();
    render(
      <RequestCard
        waitedSince={0}
        now={0}
        question="Run pnpm check?"
        options={[
          { key: "1", text: "Yes, proceed" },
          { key: "esc", text: "No, and tell Codex what to do differently" },
        ]}
        onKey={onKey}
        onTerminal={vi.fn()}
      />,
    );
    const [first, second] = screen.getAllByRole("button");
    fireEvent.keyDown(first!, { key: "2" });
    expect(onKey).not.toHaveBeenCalled();
    expect(second).toHaveTextContent("esc");
    fireEvent.click(second!);
    expect(onKey).toHaveBeenCalledExactlyOnceWith("esc");
  });

  test("the options, and no single one, take the keyboard only when it is already in the same thread", () => {
    function Page({ asking }: { asking: boolean }) {
      return (
        <>
          <input aria-label="Elsewhere" />
          <div data-slot="chat-thread">
            {asking && (
              <RequestCard
                waitedSince={0}
                now={0}
                question="Q?"
                options={[{ key: "1", text: "Advance" }]}
                onKey={vi.fn()}
                onTerminal={vi.fn()}
              />
            )}
            <textarea aria-label="Draft" />
          </div>
        </>
      );
    }
    const { rerender } = render(<Page asking={false} />);
    // A pane in the background leaves the keyboard where it is.
    const elsewhere = screen.getByRole("textbox", { name: "Elsewhere" });
    elsewhere.focus();
    rerender(<Page asking />);
    expect(document.activeElement).toBe(elsewhere);

    rerender(<Page asking={false} />);
    screen.getByRole("textbox", { name: "Draft" }).focus();
    rerender(<Page asking />);
    expect(document.activeElement).toBe(screen.getByRole("group", { name: "Options" }));
  });

  test("question mode: the tool's header before the wait, descriptions under labels, Other reply opens the terminal (decision 0119)", () => {
    const onKey = vi.fn();
    const onTerminal = vi.fn();
    render(
      <RequestCard
        waitedSince={0}
        now={4 * minute}
        header="Acceptance"
        question="Mark them as unverified and advance to done?"
        options={[
          { key: "1", text: "Mark as unverified", description: "Android checks stay open." },
          { key: "2", text: "Wait for Android testing", description: "Keep it in review." },
          { key: "3", text: "Other reply…", opensTerminal: true },
        ]}
        onKey={onKey}
        onTerminal={onTerminal}
      />,
    );
    const card = screen.getByRole("region", { name: "Waiting for reply" });
    expect(card).toHaveTextContent("Acceptance · Waiting for reply · 4 min");
    const first = screen.getByRole("button", { name: /Mark as unverified/ });
    expect(first).toHaveTextContent("Android checks stay open.");
    fireEvent.click(first);
    expect(onKey).toHaveBeenLastCalledWith("1");
    fireEvent.click(screen.getByRole("button", { name: /Other reply/ }));
    expect(onTerminal).toHaveBeenCalledOnce();
    vi.spyOn(performance, "now").mockReturnValueOnce(performance.now() + 600);
    fireEvent.keyDown(first, { key: "3" });
    expect(onTerminal).toHaveBeenCalledTimes(2);
    expect(onKey).toHaveBeenCalledOnce();
  });

  test("terminal mode: no keys, only the way to the terminal", () => {
    const onTerminal = vi.fn();
    render(
      <RequestCard
        waitedSince={null}
        now={0}
        question="Which areas should the review cover?"
        inTerminal
        onKey={vi.fn()}
        onTerminal={onTerminal}
      />,
    );
    const card = screen.getByRole("region", { name: "Waiting for reply" });
    expect(card).toHaveAttribute("data-request-mode", "terminal");
    expect(card).toHaveTextContent("This one can only be answered in the terminal");
    expect(screen.queryByRole("button", { name: "Send key 1" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open in terminal" }));
    expect(onTerminal).toHaveBeenCalledOnce();
  });

  test("settled elsewhere: says who answered and what, with nothing left to press", () => {
    const onKey = vi.fn();
    const { rerender } = render(
      <RequestCard
        waitedSince={0}
        now={minute}
        question="Push now?"
        settled={{ device: "iPhone", answer: { key: "esc" } }}
        onKey={onKey}
        onTerminal={vi.fn()}
      />,
    );
    const card = screen.getByRole("region", { name: "Answered" });
    expect(screen.getByRole("status")).toHaveTextContent("Answered on iPhone · just now");
    expect(card).toHaveTextContent("Push now?");
    expect(card).toHaveTextContent("esc");
    expect(screen.queryAllByRole("button")).toHaveLength(0);

    rerender(
      <RequestCard
        waitedSince={0}
        now={minute}
        question="Pick one"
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
        options={[{ key: "2", text: "Wait for me" }]}
        settled={{ device: "Pixel", answer: { key: "2" } }}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    expect(screen.getByRole("region", { name: "Answered" })).toHaveTextContent("2Wait for me");
  });
});

describe("RequestCard several questions (decision 0141)", () => {
  const option = (key: string, text: string) => ({ key, text });
  const questions = [
    {
      header: "Place",
      question: "Where should it go?",
      options: [
        option("1", "Materials"),
        option("2", "Settings"),
        { key: "3", text: "Other reply…", opensTerminal: true },
      ],
    },
    {
      header: "Parts",
      question: "Which parts?",
      options: [option("1", "Rules"), option("2", "Memory"), option("3", "Skills")],
      multiple: true,
    },
  ];
  const card = (onAnswer = vi.fn(), onTerminal = vi.fn()) =>
    render(
      <RequestCard
        waitedSince={0}
        now={minute}
        question="Where should it go?"
        questions={questions}
        onKey={vi.fn()}
        onAnswer={onAnswer}
        onTerminal={onTerminal}
      />,
    );

  test("asks each question in turn and answers them all at once after the last", () => {
    const onAnswer = vi.fn();
    card(onAnswer);
    const region = screen.getByRole("region", { name: "Waiting for reply" });
    expect(region).toHaveAttribute("data-request-mode", "questions");
    expect(region).toHaveTextContent("Place · 1 of 2 · Waiting for reply · 1 min");
    fireEvent.click(screen.getByRole("button", { name: /Settings/ }));
    // A single choice moves on at once and sends nothing yet.
    expect(onAnswer).not.toHaveBeenCalled();
    expect(region).toHaveTextContent("Parts · 2 of 2");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    // A multiple choice's rows are checkboxes that toggle.
    fireEvent.click(screen.getByRole("checkbox", { name: /Skills/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Rules/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Skills/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Memory/ }));
    expect(screen.getByRole("checkbox", { name: /Rules/ })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("checkbox", { name: /Skills/ })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith([["2"], ["1", "2"]]);
  });

  test("goes back to the question before with its pick kept, and Other reply opens the terminal", () => {
    const onAnswer = vi.fn();
    const onTerminal = vi.fn();
    card(onAnswer, onTerminal);
    fireEvent.click(screen.getByRole("button", { name: /Materials/ }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("Where should it go?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Other reply/ }));
    expect(onTerminal).toHaveBeenCalledOnce();
    expect(onAnswer).not.toHaveBeenCalled();
  });
});

import type { LendTaskView } from "@sigo/bots/contract";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { LendProposalCard, LendTaskCard, type LendTaskCardProps } from "./bot-lend-card.tsx";

const view: LendTaskView = {
  what: "Task for Wrap-up",
  time: "1m",
  phase: "written",
  version: 3,
  title: "Finish it",
  about: "Close what is open.",
  checks: ["Tests pass", "Docs say so"],
  says: "The agent gets this when it next waits for a message.",
};

function taskCard(change: Partial<LendTaskView> = {}, onSave?: LendTaskCardProps["onSave"]) {
  const calls = {
    onTakeBack: vi.fn(),
    onOpenTerminal: vi.fn(),
    onLendAgain: vi.fn(),
    onCancelTask: vi.fn(),
    onSave: vi.fn(onSave ?? (async () => "saved" as const)),
  };
  const card = (next: Partial<LendTaskView>) => (
    <LendTaskCard view={{ ...view, ...next }} {...calls} />
  );
  const { rerender } = render(card(change));
  return { ...calls, update: (next: Partial<LendTaskView>) => rerender(card(next)) };
}

const names = () => screen.getAllByRole("button").map(({ textContent }) => textContent);

test("each part of the loan has its own buttons", () => {
  const { update } = taskCard({ phase: "reading" });
  expect(screen.getByText("Reading the conversation")).toBeInTheDocument();
  expect(names()).toEqual(["Take back", "Open terminal"]);
  update({ phase: "written" });
  expect(names()).toEqual(["Edit", "Take back", "Open terminal"]);
  update({ phase: "taken_back" });
  expect(names()).toEqual(["Lend again…", "Cancel Task…", "Open terminal"]);
});

test("an edit sends the lines it shows, with the version it was made from", async () => {
  const { onSave, update } = taskCard();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Task" }), { target: { value: "Ship it" } });
  fireEvent.click(screen.getByRole("button", { name: "Remove Tests pass" }));
  fireEvent.click(screen.getByRole("button", { name: "Add a line" }));
  fireEvent.change(screen.getAllByRole("textbox", { name: "Thing to check" })[1]!, {
    target: { value: "Tagged" },
  });
  // Another device changes the Task meanwhile, which must not make this edit look current.
  update({ version: 4, title: "Something else" });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(onSave).toHaveBeenCalledWith({
    version: 3,
    title: "Ship it",
    about: "Close what is open.",
    checks: ["Docs say so", "Tagged"],
  });
  await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
});

test("a conflict keeps the text and lets the person decide", async () => {
  const { onSave, update } = taskCard({}, async ({ version }) =>
    version === 3 ? "conflict" : "saved",
  );
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Task" }), { target: { value: "Mine" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(/changed somewhere else meanwhile/)).toBeInTheDocument();
  update({ version: 4, title: "Theirs" });
  expect(screen.getByRole("textbox", { name: "Task" })).toHaveValue("Mine");
  expect(screen.getByRole("button", { name: "Show the other" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Save mine" }));
  expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ version: 4, title: "Mine" }));
  await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
});

test("an offline computer changes nothing, and the text of an edit stays", () => {
  const { update } = taskCard();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  update({ offline: "You can change this when Mac is back." });
  expect(screen.getByRole("textbox", { name: "Task" })).toHaveValue("Finish it");
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  expect(screen.getByText("Computer offline")).toBeInTheDocument();
});

test("a proposal lends the row that was pressed", () => {
  const terminal = { coreId: "core", terminalId: "t2" };
  const calls = { onLend: vi.fn(), onDismiss: vi.fn(), onNewTerminal: vi.fn() };
  const row = { agent: "codex", place: "sigo \u00b7 Done", off: false };
  render(
    <LendProposalCard
      {...calls}
      view={{
        kind: "pick",
        title: "Which terminal should Iris look after?",
        about: "Iris answers that agent for you.",
        rows: [
          {
            ...row,
            key: "1",
            title: "Gone",
            terminal: { coreId: "core", terminalId: "t1" },
            problem: "Not lent. This terminal has ended.",
          },
          { ...row, key: "2", title: "Review", terminal },
        ],
      }}
    />,
  );
  expect(screen.getByRole("status")).toHaveTextContent("This terminal has ended.");
  fireEvent.click(screen.getByRole("button", { name: "Lend Review" }));
  expect(calls.onLend).toHaveBeenCalledWith(terminal);
  fireEvent.click(screen.getByRole("button", { name: "None of these" }));
  expect(calls.onDismiss).toHaveBeenCalledOnce();
});

import type { LendingBot } from "@sigo/bots/contract";
import type { LendDialogView } from "@sigo/commands/lending";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { LendDialog, type LendDialogProps } from "./lend-dialog.tsx";

const bot = (botId: string, name: string): LendingBot => ({
  botId,
  name,
  avatar: { seed: 5, tone: 2 },
  modelReady: true,
});
const lendable: LendDialogView<LendingBot> = {
  kind: "lend",
  title: "Lend Wrap-up?",
  text: "Iris answers this agent for you.",
  bots: [bot("iris", "Iris")],
  chosen: bot("iris", "Iris"),
  notes: [],
  button: { label: "Lend", off: false },
};

function show(view: LendDialogView<LendingBot>, props: Partial<LendDialogProps> = {}) {
  const calls = { onClose: vi.fn(), onChoose: vi.fn(), onLend: vi.fn(), onStep: vi.fn() };
  render(<LendDialog open view={view} {...calls} {...props} />);
  return calls;
}

test("the keyboard starts on Lend, and Command Return presses it", () => {
  const { onLend } = show(lendable);
  const button = screen.getByRole("button", { name: "Lend" });
  expect(button).toHaveFocus();
  expect(screen.getByRole("dialog", { name: "Lend Wrap-up?" })).toHaveAccessibleDescription(
    "Iris answers this agent for you.",
  );
  fireEvent.keyDown(button, { key: "Enter", metaKey: true });
  expect(onLend).toHaveBeenCalledOnce();
});

test("one Bot is no choice, several are", () => {
  const { onChoose } = show({ ...lendable, bots: [bot("iris", "Iris"), bot("nova", "Nova")] });
  expect(screen.getByRole("radio", { name: "Iris" })).toBeChecked();
  fireEvent.click(screen.getByRole("radio", { name: "Nova" }));
  expect(onChoose).toHaveBeenCalledWith("nova");
});

test("while it is off the button keeps the keyboard and does nothing", () => {
  const { onLend } = show({ ...lendable, button: { label: "Lending…", off: true } });
  const button = screen.getByRole("button", { name: "Lending…" });
  expect(button).toHaveFocus();
  fireEvent.click(button);
  fireEvent.keyDown(button, { key: "Enter", ctrlKey: true });
  expect(onLend).not.toHaveBeenCalled();
});

test("a terminal that cannot be lent offers the next step", () => {
  const { onStep } = show({
    kind: "cannot",
    title: "No Bot on Mac",
    text: "Create one there.",
    next: { step: "newBot", label: "New Bot…" },
  });
  fireEvent.click(screen.getByRole("button", { name: "New Bot…" }));
  expect(onStep).toHaveBeenCalledWith("newBot");
});

test("a step that this page cannot take leaves only the way out", () => {
  const { onClose } = show(
    {
      kind: "cannot",
      title: "This terminal cannot be lent yet",
      text: "Update Sigo on Mac, then lend it.",
      next: { step: "updateSigo", label: "Update Sigo" },
    },
    { withoutSteps: ["updateSigo"] },
  );
  expect(screen.queryByRole("button", { name: "Update Sigo" })).toBeNull();
  const close = screen.getByRole("button", { name: "Close" });
  expect(close).toHaveFocus();
  fireEvent.click(close);
  expect(onClose).toHaveBeenCalled();
});

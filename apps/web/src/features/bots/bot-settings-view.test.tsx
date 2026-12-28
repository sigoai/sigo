import { createDefaultBotGuardrails } from "@sigo/bots/contract";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { expect, test, vi } from "vitest";

import { HomePanel } from "./testing/home-panel.tsx";
import { iris } from "./testing/iris.ts";

vi.mock("../environment/use-open-terminal-pane.ts", () => ({
  useOpenTerminalPane: () => () => undefined,
}));

function settings(over: Partial<ComponentProps<typeof HomePanel>> = {}) {
  const calls = {
    onTogglePause: vi.fn(),
    onStartFresh: vi.fn(),
    onUpdateAutonomy: vi.fn(),
    onDelete: vi.fn(),
    onOpenMigration: vi.fn(),
  };
  render(<HomePanel first={{ page: "settings" }} {...calls} {...over} />);
  return calls;
}

const press = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }));

test("Delete asks first and says what is gone; Cancel keeps the Bot", async () => {
  const { onDelete } = settings();
  await press("Delete\u2026");
  const dialog = await screen.findByRole("alertdialog", { name: "Delete Iris?" });
  expect(dialog).toHaveTextContent(
    "Its Tasks are assigned to you. Work in progress continues. This removes Iris with its conversation, its rules and what it has learned. It cannot be undone.",
  );
  await press("Cancel");
  expect(onDelete).not.toHaveBeenCalled();

  await press("Delete\u2026");
  await userEvent.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }),
  );
  expect(onDelete).toHaveBeenCalledOnce();
});

test("the Bot is paused and resumed here, but not twice at once", async () => {
  const { onTogglePause } = settings();
  await press("Pause");
  expect(onTogglePause).toHaveBeenCalledOnce();
  settings({ bot: { ...iris, status: "paused" }, updatingBot: true });
  expect(screen.getByRole("button", { name: "Resume" })).toBeDisabled();
});

test("the conversation can be forgotten from here", async () => {
  const { onStartFresh } = settings();
  await press("Start fresh\u2026");
  expect(onStartFresh).toHaveBeenCalledOnce();
});

test("whom an agent asks is chosen on its page, which names what is asked in any case", async () => {
  const { onUpdateAutonomy } = settings({
    bot: { ...iris, guardrails: createDefaultBotGuardrails() },
  });
  await press(/^Asks you/);
  // The row is gone, so the keyboard goes on at the way back.
  expect(screen.getByRole("button", { name: "Back to Settings" })).toHaveFocus();
  expect(document.querySelectorAll('[data-slot="bot-guardrail-row"]')).toHaveLength(2);
  await userEvent.click(screen.getAllByRole("radio")[1]!);
  expect(onUpdateAutonomy).toHaveBeenCalledExactlyOnceWith("ask_everything");

  await press(/^What Sigo/);
  expect(screen.getByRole("region", { name: "What Sigo cannot make sure of" })).toBeVisible();
  await press("Back to Asks you");
  await press("Back to Settings");
  expect(screen.getByRole("heading", { name: "Settings" })).toBeVisible();
});

test("another computer opens the way to move there, and the one it is on does nothing", async () => {
  const { onOpenMigration } = settings();
  await press("Computer: Studio");
  await userEvent.click(screen.getByRole("menuitemradio", { name: /^Studio/ }));
  expect(onOpenMigration).not.toHaveBeenCalled();
  await press("Computer: Studio");
  await userEvent.click(screen.getByRole("menuitemradio", { name: /^Cloud computer/ }));
  expect(onOpenMigration).toHaveBeenCalledExactlyOnceWith("to_cloud");
});

test("without an account a Bot stays on this computer", async () => {
  settings({ cloudOffered: false });
  await press("Computer: Studio");
  expect(screen.getAllByRole("menuitemradio")).toHaveLength(1);
  expect(screen.getByRole("menuitemradio", { name: /^Studio/ })).toBeChecked();
});

test("what is read from the computer cannot be opened while it sleeps", () => {
  settings({ canReadLive: false });
  expect(screen.getByRole("button", { name: /^Connectors/ })).toBeDisabled();
  expect(screen.getByRole("button", { name: /^Routines/ })).toBeDisabled();
  // Rules and Memory are here already.
  expect(screen.getByRole("button", { name: /^Knowledge/ })).toBeEnabled();
});

test("the Connectors that were read last can be seen while its computer is offline", () => {
  settings({ canReadLive: false, offlineComputer: "Studio" });
  expect(screen.getByRole("button", { name: /^Connectors/ })).toBeEnabled();
  expect(screen.getByRole("button", { name: /^Routines/ })).toBeDisabled();
});

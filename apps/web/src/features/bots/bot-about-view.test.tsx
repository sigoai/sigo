import type { BotDocument } from "@sigo/bots/contract";
import { skillsSummary } from "@sigo/skills/headless";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { expect, test, vi } from "vitest";

import { skillSummary } from "../skills/skill-fixtures.ts";
import { BotAbout } from "./bot-about-view.tsx";
import { HomePanel } from "./testing/home-panel.tsx";
import { iris, irisDocuments } from "./testing/iris.ts";

vi.mock("../environment/use-open-terminal-pane.ts", () => ({
  useOpenTerminalPane: () => () => undefined,
}));

const press = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }));

function about(over: Partial<ComponentProps<typeof BotAbout>> = {}) {
  const calls = { onRename: vi.fn(), onChangeAvatar: vi.fn(), onOpen: vi.fn() };
  render(
    <BotAbout
      environmentId="env_local"
      bot={iris}
      documents={irisDocuments}
      canReadLive
      updatingBot={false}
      skills={undefined}
      routines={undefined}
      {...calls}
      {...over}
    />,
  );
  return calls;
}

test("the tabs lead to each other, with the keyboard too", async () => {
  render(<HomePanel first={{ page: "about" }} />);
  expect(screen.getByRole("tab", { name: "About" })).toHaveAttribute("aria-selected", "true");
  await userEvent.click(screen.getByRole("tab", { name: "Tasks" }));
  expect(screen.getByRole("tabpanel", { name: "Tasks" })).toBeVisible();
  expect(screen.getByRole("tab", { name: "Tasks" })).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}{ArrowRight}");
  expect(screen.getByRole("tab", { name: "Settings" })).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  expect(screen.getByRole("tabpanel", { name: "About" })).toBeVisible();
});

test("a page behind a row has its own title in place of the tabs, and leads back to About", async () => {
  render(<HomePanel first={{ page: "about" }} />);
  await press(/^Memory/);
  expect(screen.queryByRole("tab")).toBeNull();
  expect(screen.getByRole("button", { name: "Back to About" })).toHaveFocus();
  await press("Back to About");
  expect(screen.getByRole("tab", { name: "About" })).toHaveFocus();
});

test("the first line of Rules says what the Bot is for, and without one it is asked for", async () => {
  const soul: BotDocument = { ...irisDocuments[0]!, content: "# Iris\n\n- Checkout in acme-app\n" };
  const { onOpen } = about({ documents: [soul] });
  await press("Checkout in acme-app");
  expect(onOpen).toHaveBeenCalledExactlyOnceWith({ page: "rules" });
  about();
  expect(screen.getByRole("button", { name: "Say what Iris is for" })).toBeVisible();
});

test("a press on the name changes it; Escape and an empty name keep the old one", async () => {
  const { onRename } = about();
  await press("Rename Iris");
  await userEvent.keyboard("Vega{Escape}");
  expect(screen.getByRole("button", { name: "Rename Iris" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await userEvent.clear(screen.getByRole("textbox", { name: "Name" }));
  await userEvent.keyboard("{Enter}");
  expect(onRename).not.toHaveBeenCalled();
  await press("Rename Iris");
  await userEvent.keyboard(" Vega {Enter}");
  expect(onRename).toHaveBeenCalledExactlyOnceWith("Vega");
});

test("a press on the picture gives another one, one at a time", async () => {
  const { onChangeAvatar } = about();
  await press("Change picture");
  expect(onChangeAvatar).toHaveBeenCalledExactlyOnceWith({ seed: 2, tone: 2 });
  const waiting = about({ updatingBot: true });
  await userEvent.click(screen.getAllByRole("button", { name: "Change picture" })[1]!);
  expect(waiting.onChangeAvatar).not.toHaveBeenCalled();
});

test("a skill that waits to be read is named", () => {
  const skills = skillsSummary([
    skillSummary("release-notes"),
    skillSummary("team-lint", {
      name: "Team lint",
      sourceKind: "imported",
      tainted: true,
      userAuthoredDescription: false,
    }),
  ]);
  about({ skills });
  expect(screen.getByRole("button", { name: /^Skills/ })).toHaveTextContent(
    "SkillsTeam lint waits for you to read it1Needs you",
  );
});

test("while the computer is away nothing of the Bot can be changed, and Rules can be read", () => {
  about({ canReadLive: false });
  expect(screen.getByRole("button", { name: "Rename Iris" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Change picture" })).toBeDisabled();
  expect(screen.getByRole("button", { name: /^Routines/ })).toBeDisabled();
  expect(screen.getByRole("button", { name: /^Rules/ })).toBeEnabled();
});

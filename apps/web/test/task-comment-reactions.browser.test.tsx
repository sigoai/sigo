import type { CommentReaction } from "@sigo/comments/contract";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";

import { NOW, makeComment } from "../src/features/tasks/task-list-test-fixture.tsx";
import { openTask, type TaskPageProps } from "./task-activity-fixture.tsx";

import "../src/styles.css";

// Emoji reactions to comments (TaskActivity board, decision 0215), with the layout, focus, and keys of a browser.

afterEach(cleanup);

const TALK = [
  makeComment({ id: "c-1", body: "Only Safari 17 is affected." }),
  makeComment({ id: "c-2", threadId: "c-1", body: "Confirmed.", createdAt: NOW - 1_800_000 }),
];

function reaction(emoji: string, accountId: string, accountName: string): CommentReaction {
  const commentId = "c-1";
  return {
    id: `${emoji}:${accountId}:${commentId}`,
    subject: { kind: "task", id: "t-1" },
    commentId,
    emoji,
    accountId,
    accountName,
    createdAt: NOW - 1_000,
  };
}

const article = (at = 0) => within(screen.getAllByRole("article")[at]!);
const chips = (at = 0) =>
  article(at)
    .queryAllByRole("button", { pressed: true })
    .concat(article(at).queryAllByRole("button", { pressed: false }))
    .map((chip) => `${chip.getAttribute("aria-label")} (${chip.getAttribute("aria-pressed")})`);

async function openReactions(at = 0) {
  await userEvent.click(article(at).getByRole("button", { name: /^React to/ }));
  return within(await screen.findByRole("menu", { name: "React" }));
}

const AGREED: TaskPageProps = { reactions: [reaction("👍", "acc-mei", "Mei")] };

test("names the people of a reaction, and joins and leaves them with a click", async () => {
  await openTask(TALK, AGREED);
  const chip = () => article().getByRole("button", { name: /^👍/ });
  expect(chip()).toHaveAccessibleName("👍 1: Mei");
  expect(chip()).toHaveAttribute("title", "Mei");
  expect(chip()).toHaveAttribute("aria-pressed", "false");
  expect(chip()).toHaveTextContent("👍1");
  const theirs = getComputedStyle(chip()).backgroundColor;

  await userEvent.click(chip());
  expect(chip()).toHaveAccessibleName("👍 2: Mei, You");
  expect(chip()).toHaveAttribute("aria-pressed", "true");
  expect(chip()).toHaveTextContent("👍2");
  await waitFor(() => expect(getComputedStyle(chip()).backgroundColor).not.toBe(theirs));

  await userEvent.click(chip());
  expect(chips()).toEqual(["👍 1: Mei (false)"]);
});

test("offers six emoji first, and takes one back when it is chosen again", async () => {
  await openTask(TALK, { role: "guest", offline: true });
  let menu = await openReactions(1);
  expect(menu.getAllByRole("menuitemcheckbox").map((item) => item.textContent)).toEqual([
    "👍",
    "🎉",
    "👀",
    "✅",
    "❤️",
    "😄",
  ]);
  await userEvent.click(menu.getByRole("menuitemcheckbox", { name: "Party" }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(chips(1)).toEqual(["🎉 1: You (true)"]);
  expect(chips(0)).toEqual([]);

  menu = await openReactions(1);
  const party = menu.getByRole("menuitemcheckbox", { name: "Party" });
  expect(party).toBeChecked();
  await userEvent.click(party);
  expect(chips(1)).toEqual([]);
});

test("reacts with the keyboard alone, from the short row and from the whole list", async () => {
  await openTask(TALK);
  const react = () => article().getByRole("button", { name: /^React to/ });
  react().focus();
  await userEvent.keyboard("{Enter}");
  const menu = within(await screen.findByRole("menu", { name: "React" }));
  await waitFor(() =>
    expect(menu.getByRole("menuitemcheckbox", { name: "Thumbs up" })).toHaveFocus(),
  );
  await userEvent.keyboard("{ArrowRight}{ArrowRight}{Enter}");
  expect(chips()).toEqual(["👀 1: You (true)"]);
  await waitFor(() => expect(react()).toHaveFocus());

  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(screen.getByRole("menuitemcheckbox", { name: "Eyes" })).toBeChecked());
  await waitFor(() =>
    expect(screen.getByRole("menuitemcheckbox", { name: "Thumbs up" })).toHaveFocus(),
  );
  await userEvent.keyboard("{ArrowLeft}{Enter}");
  const search = await screen.findByRole("combobox", { name: "Search emoji" });
  expect(search).toHaveFocus();
  const selected = () => screen.getByRole("option", { selected: true });
  await waitFor(() => expect(selected()).toHaveAccessibleName("grinning face"));
  await userEvent.keyboard("{ArrowDown}{ArrowRight}");
  expect(selected()).not.toHaveAccessibleName("grinning face");
  expect(search).toHaveAttribute("aria-activedescendant", selected().id);

  await userEvent.keyboard("rocket");
  expect(selected()).toHaveAccessibleName("rocket");
  await userEvent.keyboard("{Enter}");
  expect(chips()).toEqual(["👀 1: You (true)", "🚀 1: You (true)"]);
  await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
});

test("says when no emoji is found, and scrolls the list to the one that the keys reach", async () => {
  await openTask(TALK);
  await userEvent.click((await openReactions()).getByRole("menuitem", { name: "All emoji" }));
  const list = screen.getByRole("listbox", { name: "Emoji" });
  await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(1_800));
  await userEvent.keyboard("{ArrowDown>30/}");
  const { top, bottom } = screen.getByRole("option", { selected: true }).getBoundingClientRect();
  const view = list.getBoundingClientRect();
  expect(list.scrollTop).toBeGreaterThan(0);
  expect(top).toBeGreaterThanOrEqual(view.top);
  expect(bottom).toBeLessThanOrEqual(view.bottom);

  await userEvent.keyboard("qwertyuiop");
  expect(screen.getByText("No emoji found")).toBeVisible();
  await userEvent.keyboard("{Enter}{Escape}");
  await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
  expect(chips()).toEqual([]);
});

test("takes the reactions away with their comment, and brings them back with it", async () => {
  await openTask(TALK, AGREED);
  await userEvent.click(article().getByRole("button", { name: /^More actions/ }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByText("Only Safari 17 is affected.")).toBeNull());
  expect(screen.queryByRole("group", { name: "Reactions" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: /^Undo/ }));
  await waitFor(() => expect(chips()).toEqual(["👍 1: Mei (false)"]));
});

import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { openTask } from "./task-activity-fixture.tsx";

import "../src/styles.css";

// Following a Task (TaskActivity board, decision 0215).

afterEach(cleanup);

const button = (name: string) => screen.findByRole("button", { name });
const tooltip = async () => (await screen.findByRole("tooltip")).textContent;

it("says that the reader follows a Task, and changes it at once, offline too", async () => {
  await openTask([], { followers: ["acc-zio", "acc-mei"], offline: true });
  expect(await button("Following")).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(await button("Following"));
  expect(await button("Follow")).toHaveAttribute("aria-pressed", "false");
  await userEvent.click(await button("Follow"));
  expect(await button("Following")).toHaveAttribute("aria-pressed", "true");
});

it("names who else follows the Task, for the pointer and for the keys", async () => {
  await openTask([], { followers: ["acc-sam", "acc-mei"] });
  await userEvent.hover(await button("Follow"));
  expect(await tooltip()).toBe("Hear about this TaskMei and Sam Guest follow it");
  cleanup();
  await openTask([], { followers: ["acc-zio", "acc-mei"] });
  const following = await button("Following");
  act(() => following.focus());
  expect(await tooltip()).toBe("You hear about this Task. Press to stopMei follows it too");
});

it("lets a Guest follow, and counts people whose names are not known yet", async () => {
  await openTask([], { followers: ["acc-sam", "acc-mei"], role: "guest", members: [] });
  await userEvent.hover(await button("Follow"));
  expect(await tooltip()).toBe("Hear about this Task2 people follow it");
});

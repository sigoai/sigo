import { expect, test } from "vitest";

import { workbenchComputers, type EnvironmentOrigin } from "./environment-origin.ts";

const hostKey = "h".repeat(43);
const computers: { id: string; name?: string; origin?: EnvironmentOrigin }[] = [
  { id: "installed", origin: { kind: "installed", hostKey } },
  { id: "worktree", origin: { kind: "development", hostKey, label: "MacBook Pro (main)" } },
  { id: "cloud", origin: { kind: "cloud" } },
  // Not reported yet. Its name says nothing about what it is.
  { id: "unreported", name: "MacBook Pro (main)" },
];

test("a release build leaves out development environments, by origin and not by name", () => {
  expect(workbenchComputers(computers, false).map(({ id }) => id)).toEqual([
    "installed",
    "cloud",
    "unreported",
  ]);
});

test("a development build shows every environment", () => {
  expect(workbenchComputers(computers, true).map(({ id }) => id)).toEqual([
    "installed",
    "worktree",
    "cloud",
    "unreported",
  ]);
});

import { afterEach, expect, test } from "vitest";

import {
  clearFocusedRoot,
  focusedRootKey,
  getFocusedRoot,
  publishFocusedRoot,
  type FocusedRootTarget,
} from "./focused-root.ts";

afterEach(() => {
  publishFocusedRoot(undefined);
});

test("publishes terminal, file, and space root targets and clears only matching entries", () => {
  const terminal: FocusedRootTarget = {
    kind: "terminal",
    environmentId: "env-1",
    coreId: "core-1",
    address: "t1",
    cwd: "/repo/a",
    paneId: "p1",
  };
  const file: FocusedRootTarget = {
    kind: "file",
    environmentId: "env-1",
    coreId: "core-1",
    path: "/repo/b/README.md",
    paneId: "p2",
  };
  const space: FocusedRootTarget = {
    kind: "space",
    environmentId: "env-1",
    coreId: "core-1",
    spaceId: "sp-1",
    folder: "/repo/c",
  };

  publishFocusedRoot(terminal);
  expect(getFocusedRoot()).toEqual(terminal);
  expect(focusedRootKey(terminal)).toBe("terminal:env-1:core-1:t1");

  publishFocusedRoot(file);
  expect(getFocusedRoot()).toEqual(file);
  // Clearing the stale terminal entry must not clobber the active file pane target.
  clearFocusedRoot(terminal);
  expect(getFocusedRoot()).toEqual(file);

  publishFocusedRoot(space);
  expect(getFocusedRoot()).toEqual(space);
  expect(focusedRootKey(space)).toBe("space:env-1:core-1:sp-1");

  clearFocusedRoot(space);
  expect(getFocusedRoot()).toBeUndefined();
});

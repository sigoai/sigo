import { expect, test } from "vitest";

import { focusedRoot } from "./focused-root.ts";

const place = { environmentId: "e", coreId: "c", spaceId: "s" };

test("Files follow the focused pane, and the Space only where it is empty", () => {
  expect(focusedRoot(place, { content: { terminal: "t1" } })).toEqual({
    kind: "terminal",
    reference: { environmentId: "e", coreId: "c", terminalId: "t1" },
  });
  expect(focusedRoot(place, { content: { file: { path: "/repo/a.ts" } } })).toEqual({
    kind: "file",
    environmentId: "e",
    coreId: "c",
    path: "/repo/a.ts",
  });
  expect(focusedRoot(place, { content: null })).toEqual({ kind: "space", ...place });
  expect(focusedRoot(place, undefined)).toEqual({ kind: "space", ...place });
});

import { expect, test } from "vitest";

import { computerLink, spaceLink } from "./computer-links.ts";

test("a tab belongs to a Space, never to the Computer overview", () => {
  expect(spaceLink("env", "main", "alpha", "1e5")).toEqual({
    to: "/computers/$environmentId/spaces/$coreId/$spaceId",
    params: { environmentId: "env", coreId: "main", spaceId: "alpha" },
    search: { tab: "1e5" },
  });
  expect(spaceLink("env", "main", "alpha").search).toEqual({});
  expect(computerLink("env").search).toEqual({});
});

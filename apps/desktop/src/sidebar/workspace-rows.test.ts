import { expect, test } from "nsh/test";

import { buildWorkspaceRows } from "./workspace-rows.ts";

const rowsWith = (explainers: boolean) =>
  buildWorkspaceRows({
    workspaces: [
      { workspaceId: "pay", name: "Payments", tone: 1, shared: true, route: "/?workspaces=pay" },
      {
        workspaceId: "crit",
        name: "Design Crit",
        tone: 2,
        shared: false,
        route: "/?workspaces=crit",
      },
    ],
    waiting: undefined,
    open: "pay",
    explainers,
  }).map(({ name }) => name);

test("the open Workspace lists its pages, and Explainers only where the Service has them", () => {
  expect(rowsWith(true)).toEqual([
    "Payments",
    "Tasks",
    "Projects",
    "Documents",
    "Explainers",
    "Design Crit",
    "My Explainers",
  ]);
  expect(rowsWith(false)).toEqual(["Payments", "Tasks", "Projects", "Documents", "Design Crit"]);
});

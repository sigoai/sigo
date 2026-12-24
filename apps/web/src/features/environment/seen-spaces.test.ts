import { parseLayoutViews } from "@sigo/layout/client";
import { expect, test } from "vitest";

import { seenSpaces, seenSpacesSchema } from "./seen-spaces.ts";

const block = (id: string, content: object) => ({
  id,
  type: "block",
  title: "secret-title",
  content,
});
const checkout = (path: string, branch: string, linked: boolean) => ({
  path,
  branch,
  head: "abc1234",
  behind: 2,
  linked,
});
const repository = (path: string, branch: string, linked: boolean) => ({
  commonDir: "/Users/ada/shop/.git",
  branch,
  head: "abc1234",
  behind: 2,
  worktrees: [],
  checkout: checkout(path, branch, linked),
});

test("only what the sidebar and the Space page show is kept", () => {
  const layouts = parseLayoutViews({
    c1: {
      version: 3,
      home: "/Users/ada",
      places: { tree: "/Users/ada/shop/.worktrees/pay", main: "/Users/ada/shop" },
      repositories: {
        tree: repository("/Users/ada/shop/.worktrees/pay", "fix/pay", true),
        main: repository("/Users/ada/shop", "main", false),
      },
      value: {
        futureField: "secret-future",
        spaces: [
          {
            id: "tree",
            folder: "/Users/ada/shop/.worktrees/pay",
            secretNote: "secret-note",
            tabs: [{ id: "a", name: "secret-tab", root: block("p1", { terminal: "t2" }) }],
          },
          {
            id: "main",
            name: "Shop",
            tabs: [
              {
                id: "b",
                root: {
                  id: "r",
                  type: "row",
                  children: [
                    block("p2", { terminal: "t1", command: "secret-command" }),
                    block("p3", { file: { path: "/Users/ada/shop/secret.ts" } }),
                  ],
                },
              },
            ],
          },
        ],
      },
    },
  });
  const kept = seenSpaces(layouts);
  expect(kept).toEqual({
    c1: [
      {
        spaceId: "main",
        name: "Shop",
        branch: "main",
        behind: 2,
        nested: false,
        terminals: ["t1"],
      },
      {
        spaceId: "tree",
        name: "pay",
        branch: "fix/pay",
        behind: 2,
        nested: true,
        terminals: ["t2"],
      },
    ],
  });
  expect(JSON.stringify(kept)).not.toMatch(/secret|\/Users/);
  expect(seenSpacesSchema.parse(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
});

test("a record of the whole layout, as an earlier build wrote it, is not read", () => {
  expect(seenSpacesSchema.safeParse({ c1: { version: 1, value: { spaces: [] } } }).success).toBe(
    false,
  );
});

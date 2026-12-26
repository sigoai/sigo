import type { LayoutView } from "@sigo/layout/client";
import { NO_INBOX_MARK, type InboxEntry, type TerminalDirectory } from "@sigo/terminals/contract";
import { describe, expect, it } from "vitest";

import { spaceRows } from "./space-rows.ts";

const NOW = 10 * 60 * 60_000;
const terminal = (
  terminalId: string,
  state: "live" | "exited" = "live",
  cwd = "/Users/me/sigo",
) => ({
  terminalId,
  name: null,
  title: `${terminalId} title`,
  state,
  cwd,
});
const untitled = { ...terminal("far", "live", "/srv"), title: "far", program: { name: "zsh" } };
const directory = {
  environmentId: "env",
  name: "MacBook Pro",
  cores: [
    {
      coreId: "local",
      name: "default",
      terminals: [terminal("agent"), terminal("shell"), terminal("old", "exited"), untitled],
    },
  ],
} as TerminalDirectory;
const pane = (id: string, content: object | null, title?: string) => ({
  id,
  type: "block",
  content,
  ...(title && { title }),
});
const layout = {
  version: 1,
  home: "/Users/me",
  value: {
    spaces: [
      {
        id: "sp",
        name: "sigo",
        tabs: [
          { id: "one", name: null, root: pane("p1", { terminal: "agent" }) },
          {
            id: "two",
            name: null,
            root: {
              id: "row",
              type: "row",
              children: [
                pane("p2", { terminal: "shell" }),
                {
                  id: "col",
                  type: "column",
                  children: [
                    pane("p3", { file: { path: "/Users/me/sigo/notes.md" } }),
                    pane("p4", { terminal: "old" }),
                  ],
                },
              ],
            },
          },
          { id: "three", name: null, root: pane("p5", { terminal: "just-made" }) },
          { id: "four", name: null, root: pane("p6", { terminal: "far" }) },
        ],
      },
    ],
  },
} as unknown as LayoutView;
const agent: InboxEntry = {
  reference: { environmentId: "env", coreId: "local", terminalId: "agent" },
  createdAt: 1,
  group: "attention",
  state: null,
  title: "SIGO-13 wrap-up",
  agent: "claude",
  kind: null,
  message: "Move on to done?",
  progress: null,
  since: NOW - 60_000,
  turn: 1,
  parent: null,
  cwd: null,
  request: null,
  mark: NO_INBOX_MARK,
};
const build = (off = false) =>
  spaceRows({ directory, layout, coreId: "local", spaceId: "sp", entries: [agent], off, now: NOW });

describe("spaceRows", () => {
  it("lists agents, shells and files in the order of the tabs", () => {
    expect(build().map(({ name, line, mark }) => [name, line, mark])).toEqual([
      ["SIGO-13 wrap-up", "Move on to done?", "needs"],
      ["shell title", "~/sigo", undefined],
      ["notes.md", "File pane · View on computer", undefined],
      ["old title", "Ended", undefined],
      ["Terminal", undefined, undefined],
      ["zsh", "/srv", undefined],
    ]);
  });

  it("joins the panes of one tab only", () => {
    expect(build().map(({ joined }) => [joined.above, joined.below])).toEqual([
      [false, false],
      [false, true],
      [true, true],
      [true, false],
      [false, false],
      [false, false],
    ]);
  });

  it("opens what still runs and nothing else", () => {
    expect(build().map(({ target }) => target?.reference.terminalId)).toEqual([
      "agent",
      "shell",
      undefined,
      undefined,
      undefined,
      "far",
    ]);
  });

  it("claims nothing about an agent out of reach", () => {
    expect(build(true)[0]).toMatchObject({ mark: undefined, strong: false, time: "" });
  });

  it("is empty for a Space that was closed", () => {
    expect(
      spaceRows({
        directory,
        layout,
        coreId: "local",
        spaceId: "gone",
        entries: [],
        off: false,
        now: NOW,
      }),
    ).toEqual([]);
  });
});

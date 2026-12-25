import {
  ChatCommandKind,
  ChatCommandSource,
  ChatCommandsProblemReason,
} from "@sigo/daemon-protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createChatDrafts, type ChatDraftSlot } from "./chat-drafts.ts";
import type { FakeStatus } from "./testing/fake-chat.ts";
import { box, paste, png, press, showChatComposer, write } from "./testing/show-chat-composer.tsx";

// The `/` and `$` menu of the message field (decision 0202). What it matches and in which order is tested in
// `@sigo/commands/agent`; here it is what the person sees, presses and hears.

const { COMMAND, SKILL } = ChatCommandKind;
const { BUILTIN, PERSONAL, PLUGIN, PROJECT, SYSTEM } = ChatCommandSource;

const MODEL = { name: "/model", description: "Set the AI model", kind: COMMAND, source: BUILTIN };
const COMPACT = {
  name: "/compact",
  description: "Keep a summary",
  hint: "[instructions]",
  kind: COMMAND,
  source: BUILTIN,
};
const RENAME = {
  name: "/rename",
  description: "Name this conversation",
  hint: "<name>",
  kind: COMMAND,
  source: BUILTIN,
};
const DESIGN = {
  name: "/design",
  description: "Draw a screen",
  kind: SKILL,
  source: PROJECT,
};
const DEPLOY = { name: "/deploy", description: "Ship it", kind: SKILL, source: PROJECT };
const RESEARCH = {
  name: "/deep-research",
  description: "Search many sources",
  kind: SKILL,
  source: PERSONAL,
};
const CAVEMAN = {
  name: "/caveman:caveman",
  description: "Fewer words, in caveman mode",
  kind: SKILL,
  source: PLUGIN,
};
const CLAUDE = [CAVEMAN, MODEL, RESEARCH, DESIGN, COMPACT, DEPLOY];
const CODEX = [
  MODEL,
  { name: "$design", description: "Draw a screen", kind: SKILL, source: PROJECT },
  { name: "$skill-creator", description: "Write a skill", kind: SKILL, source: SYSTEM },
];

let draftSlot: ChatDraftSlot;
beforeEach(() => {
  draftSlot = createChatDrafts().slot("c1");
  // jsdom has neither.
  URL.createObjectURL = () => "blob:sigo-test";
  URL.revokeObjectURL = vi.fn();
});
afterEach(cleanup);

const idle: FakeStatus = { phase: { case: "idle", value: {} } };
const show = (readCommands: () => unknown, status = idle) =>
  showChatComposer({ status, replies: { ReadCommands: readCommands } }, draftSlot);
const showList = (commands: readonly object[]) => show(() => ({ commands }));

const options = () => screen.getAllByRole("option").map((row) => row.textContent);
const chosen = () => screen.getByRole("option", { selected: true }).textContent;
const FAILED = {
  problem: {
    reason: ChatCommandsProblemReason.FAILED,
    text: "Claude Code did not answer in time.",
  },
};

/** Replies in the order of the reads, each when the test says so. */
function held() {
  const waiting: ((reply: unknown) => void)[] = [];
  return {
    read: () => new Promise((resolve) => waiting.push(resolve)),
    reads: () => waiting.length,
    answer: (reply: unknown) => act(async () => waiting.at(-1)?.(reply)),
  };
}

describe("what it lists", () => {
  test("`/` alone shows named groups, the project first, and every row says and reads out its source", async () => {
    showList(CLAUDE);
    write("/");
    const list = await screen.findByRole("listbox", { name: "Commands and skills" });
    const groups = within(list).getAllByRole("group");
    expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
      "Project",
      "Commands",
      "Personal",
      "Plugins",
    ]);
    expect(options()).toEqual([
      "/deploy Project Ship it",
      "/design Project Draw a screen",
      "/compact [instructions] Built-in Keep a summary",
      "/model Built-in Set the AI model",
      "/deep-research Personal Search many sources",
      "/caveman:caveman Plugin Fewer words, in caveman mode",
    ]);
    expect(
      within(list).getByRole("option", { name: "/design Project Draw a screen" }),
    ).toBeVisible();
    expect(within(list).getAllByText("Built-in")).toHaveLength(2);
    expect(box()).toHaveAttribute(
      "aria-activedescendant",
      screen.getByRole("option", { selected: true }).id,
    );
  });

  test("it has every row", async () => {
    showList(
      Array.from({ length: 120 }, (_, at) => ({
        ...DESIGN,
        name: `/skill-${at}`,
        description: "",
      })),
    );
    write("/");
    await screen.findByRole("listbox");
    expect(options()).toHaveLength(120);
  });

  test("typed text shows one ranked list, also by description", async () => {
    showList(CLAUDE);
    write("/de");
    await screen.findByRole("listbox");
    expect(options().map((label) => label?.split(" ")[0])).toEqual([
      "/deploy",
      "/design",
      "/deep-research",
      "/model",
      "/caveman:caveman",
    ]);
    for (const name of ["Project", "Commands", "Personal", "Plugins"])
      expect(screen.queryByRole("group", { name })).toBeNull();
  });

  test("`$` lists the skills of an agent that writes them so, also in a sentence", async () => {
    showList(CODEX);
    write("please run $");
    await screen.findByRole("listbox", { name: "Skills" });
    expect(options()).toEqual([
      "$design Project Draw a screen",
      "$skill-creator System Write a skill",
    ]);
    write("please run $de");
    press("Enter");
    expect(box()).toHaveValue("please run $design ");
  });

  test("`$` is plain text for another agent", async () => {
    const { sent } = showList(CLAUDE);
    write("costs $de");
    await waitFor(() => expect(sent("ReadCommands")).toHaveLength(1));
    await act(async () => undefined);
    expect(screen.queryByRole("listbox")).toBeNull();
    press("Enter");
    await waitFor(() => expect(sent("Send")).toMatchObject([{ text: "costs $de" }]));
  });
});

describe("the keys", () => {
  test("the arrows move, and Esc closes it and keeps the text until another word", async () => {
    showList(CLAUDE);
    write("/");
    await screen.findByRole("listbox");
    expect(chosen()).toMatch(/^\/deploy /);
    const pointedAt = box().getAttribute("aria-activedescendant");
    press("ArrowDown");
    expect(chosen()).toMatch(/^\/design /);
    // A screen reader reads the new row only when the field points at another one.
    expect(box().getAttribute("aria-activedescendant")).not.toBe(pointedAt);
    press("ArrowUp");
    press("ArrowUp");
    expect(chosen()).toMatch(/^\/caveman:caveman /);
    press("ArrowDown");
    expect(chosen()).toMatch(/^\/deploy /);
    press("Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(box()).toHaveValue("/");
    write("/de");
    expect(screen.queryByRole("listbox")).toBeNull();
    write("");
    write("/");
    expect(await screen.findByRole("listbox")).toBeVisible();
  });

  test("Enter runs one of the agent's own commands that needs no words; Tab only writes it", async () => {
    const { sent } = showList(CLAUDE);
    write("/mo");
    await screen.findByRole("listbox");
    press("Tab");
    expect(box()).toHaveValue("/model ");
    expect(sent("Send")).toEqual([]);
    write("/mo");
    press("Enter");
    await waitFor(() => expect(sent("Send")).toMatchObject([{ text: "/model" }]));
    expect(box()).toHaveValue("");
    write("/comp");
    press("Enter");
    await waitFor(() => expect(sent("Send")).toMatchObject([{}, { text: "/compact" }]));
  });

  test("a skill, a command that needs words, and an entry without a kind are only written", async () => {
    const { sent } = showList([DESIGN, RENAME, { name: "/old", description: "" }]);
    for (const [typed, taken] of [
      ["/des", "/design "],
      ["\uFF0Fdes", "/design "],
      ["/ren", "/rename "],
      ["/old", "/old "],
    ] as const) {
      write(typed);
      await screen.findByRole("listbox");
      press("Enter");
      expect(box()).toHaveValue(taken);
    }
    expect(sent("Send")).toEqual([]);
  });

  test("a click takes a row as Enter does", async () => {
    showList(CLAUDE);
    write("/");
    fireEvent.mouseDown(await screen.findByRole("option", { name: /^\/design / }));
    expect(box()).toHaveValue("/design ");
  });

  test("Enter of an input method takes no row and sends nothing", async () => {
    const { sent } = showList(CLAUDE);
    write("\uFF0Fmo");
    await screen.findByRole("listbox");
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(box(), { key: "Enter", keyCode: 229 });
    expect(box()).toHaveValue("\uFF0Fmo");
    expect(sent("Send")).toEqual([]);
  });

  test("it opens with a picture in the draft, which stays when a command runs", async () => {
    const { sent } = showList(CLAUDE);
    paste([png()]);
    write("/mo");
    await screen.findByRole("listbox");
    press("Enter");
    await waitFor(() => expect(sent("Send")).toMatchObject([{ text: "/model", images: [] }]));
    expect(screen.getByRole("button", { name: /Remove/ })).toBeInTheDocument();
  });
});

describe("rows that no name brought there", () => {
  const LIST = [
    {
      name: "/usage",
      description: "Session cost",
      aliases: ["/cost"],
      kind: COMMAND,
      source: BUILTIN,
    },
    { name: "/memory", description: "Memory settings", kind: COMMAND, source: BUILTIN },
    { name: "/hooks", description: "Hook settings", kind: COMMAND, source: BUILTIN },
  ];

  test("Enter sends what is written and Tab does nothing, until an arrow key chooses a row", async () => {
    const { sent } = showList(LIST);
    write("/settings");
    await screen.findByRole("listbox");
    expect(options()).toHaveLength(2);
    expect(screen.queryByRole("option", { selected: true })).toBeNull();
    expect(box()).not.toHaveAttribute("aria-activedescendant");
    // The focus stays where the person types.
    expect(press("Tab")).toBe(false);
    expect(box()).toHaveValue("/settings");
    press("Enter");
    await waitFor(() => expect(sent("Send")).toMatchObject([{ text: "/settings" }]));

    write("/settings");
    press("ArrowUp");
    expect(chosen()).toMatch(/^\/memory /);
    press("ArrowDown");
    expect(chosen()).toMatch(/^\/hooks /);
    press("Enter");
    await waitFor(() => expect(sent("Send")).toHaveLength(2));
    expect(sent("Send")[1]).toMatchObject({ text: "/hooks" });
  });

  test("another name of a command takes that command", async () => {
    const { sent } = showList(LIST);
    write("/cost");
    await screen.findByRole("listbox");
    expect(chosen()).toMatch(/^\/usage /);
    press("Enter");
    await waitFor(() => expect(sent("Send")).toMatchObject([{ text: "/usage" }]));
  });
});

describe("without a list", () => {
  test("it says that it loads, and what is written still goes out", async () => {
    const { sent } = show(held().read);
    write("/mo");
    expect(await screen.findByText("Loading commands and skills")).toBeVisible();
    expect(screen.queryByRole("listbox")).toBeNull();
    press("Enter");
    await waitFor(() => expect(sent("Send")).toMatchObject([{ text: "/mo" }]));
  });

  test("it names what matches nothing, and what is written still goes out", async () => {
    const { sent } = showList(CLAUDE);
    write("/dpl");
    expect(await screen.findByText("No command or skill matches /dpl.")).toBeVisible();
    press("Enter");
    await waitFor(() => expect(sent("Send")).toMatchObject([{ text: "/dpl" }]));
  });

  test("it says why it did not load; Enter sends, and only `Try again` reads again", async () => {
    const list = held();
    const { sent } = show(list.read);
    write("/mo");
    await waitFor(() => expect(list.reads()).toBe(1));
    await list.answer(FAILED);
    const words = "Commands and skills did not load. Claude Code did not answer in time.";
    expect(screen.getByText(words)).toHaveAttribute("role", "status");
    const again = screen.getByRole("button", { name: "Try again" });
    again.focus();
    fireEvent.click(again);
    expect(screen.getByText("Loading commands and skills")).toBeVisible();
    // The button is gone, and the focus is where the person types.
    expect(box()).toHaveFocus();
    await waitFor(() => expect(list.reads()).toBe(2));
    await list.answer({ commands: CLAUDE });
    expect(options()).toHaveLength(2);

    write("");
    write("/dpl");
    press("Enter");
    await waitFor(() => expect(sent("Send")).toMatchObject([{ text: "/dpl" }]));
  });

  test("Esc closes the words and does not stop the agent", async () => {
    const { sent } = show(() => FAILED, { phase: { case: "working", value: { line: "Reading" } } });
    await screen.findByRole("button", { name: "Stop Claude Code" });
    write("/mo");
    await screen.findByRole("button", { name: "Try again" });
    press("Escape");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(box()).toHaveValue("/mo");
    expect(sent("Stop")).toEqual([]);
  });

  test("a terminal that has none has no menu", async () => {
    const { sent } = show(() => ({
      problem: { reason: ChatCommandsProblemReason.UNSUPPORTED, text: "" },
    }));
    write("/model");
    await waitFor(() => expect(sent("ReadCommands")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText(/commands and skills/i)).toBeNull());
    press("Enter");
    await waitFor(() => expect(sent("Send")).toMatchObject([{ text: "/model" }]));
  });
});

describe("a newer list", () => {
  /** Opens the menu a second time, over the list of the first. */
  async function openAgain() {
    const list = held();
    show(list.read);
    write("/");
    await waitFor(() => expect(list.reads()).toBe(1));
    await list.answer({ commands: CLAUDE });
    write("");
    write("/");
    await waitFor(() => expect(list.reads()).toBe(2));
    expect(options()).toHaveLength(6);
    return list;
  }

  test("takes the place of the shown one and keeps the chosen row", async () => {
    const list = await openAgain();
    press("ArrowDown");
    expect(chosen()).toMatch(/^\/design /);
    await list.answer({ commands: [...CLAUDE, { ...DEPLOY, name: "/audit" }] });
    expect(options()).toHaveLength(7);
    expect(chosen()).toMatch(/^\/design /);
  });

  test("keeps the first row too when the person has not moved", async () => {
    const list = await openAgain();
    await list.answer({ commands: [...CLAUDE, { ...DEPLOY, name: "/audit" }] });
    expect(chosen()).toMatch(/^\/deploy /);
    press("Enter");
    expect(box()).toHaveValue("/deploy ");
  });

  test("without the chosen row, the one in its place is chosen", async () => {
    const list = await openAgain();
    press("ArrowUp");
    await list.answer({ commands: [DEPLOY, DESIGN] });
    expect(chosen()).toMatch(/^\/design /);
  });

  test("does not wait behind the list of another folder", async () => {
    const list = held();
    const { moveTo } = show(list.read);
    write("/");
    await waitFor(() => expect(list.reads()).toBe(1));
    await list.answer({ commands: CLAUDE });
    moveTo("/work/other");
    expect(screen.getByText("Loading commands and skills")).toBeVisible();
    await waitFor(() => expect(list.reads()).toBe(2));
    await list.answer({ commands: [MODEL] });
    expect(options()).toEqual(["/model Built-in Set the AI model"]);
  });

  test("that fails leaves the list as it is", async () => {
    const list = await openAgain();
    await list.answer(FAILED);
    expect(options()).toHaveLength(6);
  });
});

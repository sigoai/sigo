import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import {
  agentCommandGroups,
  agentCommandMenu,
  agentCommandSource,
  agentCommandTrigger,
  chosenAgentCommand,
  nextRow,
  offeredAgentCommands,
  readsAgentCommands,
  takeAgentCommand,
  type AgentCommand,
  type AgentCommandList,
} from "./agent-commands.ts";

const command = (name: string, source: number, rest: Partial<AgentCommand> = {}): AgentCommand => ({
  name,
  description: "",
  hint: "",
  aliases: [],
  kind: source === 2 ? 1 : 2,
  source,
  ...rest,
});

const LIST = [
  command("/model", 2),
  command("/compact", 2, { hint: "[instructions]" }),
  command("/zoom", 1),
  command("/acme:design", 4),
  command("/design-review", 3, { description: "Look at a screen" }),
  command("/design", 1),
  command("/init", 2, { description: "Write down the design of this project" }),
  command("/imagegen", 5),
];

const names = (typed: string, list: readonly AgentCommand[] = LIST) => {
  const trigger = agentCommandTrigger(typed);
  if (!trigger) return undefined;
  return agentCommandGroups(list, trigger).map(({ name, commands }) => [
    name,
    commands.map((entry) => entry.name),
  ]);
};

describe("when the list opens", () => {
  test.each([
    ["/", { mark: "/", typed: "", start: 0 }],
    ["/De", { mark: "/", typed: "De", start: 0 }],
    ["\uFF0Fde", { mark: "/", typed: "de", start: 0 }],
    ["$de", { mark: "$", typed: "de", start: 0 }],
    // The Pinyin keyboard of iOS puts U+2006 between the syllables that it still composes.
    ["/z\u2006z", { mark: "/", typed: "zz", start: 0 }],
    ["run $shi\u2006p", { mark: "$", typed: "ship", start: 4 }],
    ["please run\n$de", { mark: "$", typed: "de", start: 11 }],
  ])("%j opens it", (before, trigger) => {
    expect(agentCommandTrigger(before)).toEqual(trigger);
  });

  test.each(["", " /de", "see /de", "see \uFF0Fde", "/design alpha", "US$5", "a $b c"])(
    "%j is plain text",
    (before) => {
      expect(agentCommandTrigger(before)).toBeUndefined();
    },
  );

  test("`$` is plain text for an agent without entries of that kind", () => {
    expect(offeredAgentCommands(LIST, { mark: "$" })).toBeUndefined();
    expect(names("$")).toEqual([]);
  });
});

describe("what it shows", () => {
  test("nothing typed shows groups, the project first, each by name", () => {
    expect(names("/")).toEqual([
      ["Project", ["/design", "/zoom"]],
      ["Commands", ["/compact", "/init", "/model"]],
      ["Personal", ["/design-review", "/imagegen"]],
      ["Plugins", ["/acme:design"]],
    ]);
  });

  test("typed text shows one list: names that start with it, that have it, then descriptions", () => {
    expect(names("/DESIGN")).toEqual([
      [undefined, ["/design", "/design-review", "/acme:design", "/init"]],
    ]);
    expect(names("/m")).toEqual([
      [undefined, ["/model", "/zoom", "/compact", "/imagegen", "/acme:design"]],
    ]);
    expect(names("/dpl")).toEqual([]);
  });

  test("Codex's `/` has its skills too, and its `$` has only them", () => {
    const codex = [command("/model", 2), command("$design", 1), command("$docs", 5)];
    expect(names("/", codex)).toEqual([
      ["Project", ["$design"]],
      ["Commands", ["/model"]],
      ["Personal", ["$docs"]],
    ]);
    expect(names("look: $d", codex)).toEqual([[undefined, ["$design", "$docs"]]]);
  });

  test("an older Host daemon does not say where entries come from, and they still show", () => {
    const old = [command("/b", 0, { kind: 0 }), command("/a", 0, { kind: 0 })];
    expect(names("/", old)).toEqual([[undefined, ["/a", "/b"]]]);
    expect(old.map(agentCommandSource)).toEqual(["", ""]);
    // So does a source that this client does not know yet.
    expect(names("/", [command("/c", 9)])).toEqual([[undefined, ["/c"]]]);
  });

  test("each row says where it comes from", () => {
    expect([1, 2, 3, 4, 5].map((source) => agentCommandSource({ source }))).toEqual([
      "Project",
      "Built-in",
      "Personal",
      "Plugin",
      "System",
    ]);
  });

  test("another name finds its command, after the names; an exact one comes first", () => {
    const list = [
      command("/usage", 2, { aliases: ["/cost", "/stats"] }),
      command("/costume", 1),
      command("/my-cost", 1),
      command("/doctor", 2, { description: "What skills cost" }),
    ];
    expect(names("/cost", list)).toEqual([
      [undefined, ["/usage", "/costume", "/my-cost", "/doctor"]],
    ]);
    expect(names("/cos", list)).toEqual([
      [undefined, ["/costume", "/my-cost", "/usage", "/doctor"]],
    ]);
    // A command with the name itself comes before one that has it as another name.
    expect(names("/cost", [...list, command("/cost", 4)])?.[0]?.[1]?.[0]).toBe("/cost");
    // Another name is no row of its own.
    expect(names("/", list)?.flatMap(([, rows]) => rows)).not.toContain("/cost");
  });
});

describe("the row that Return takes", () => {
  const chosen = (typed: string, list: readonly AgentCommand[], kept?: [string, number]) => {
    const trigger = agentCommandTrigger(typed)!;
    const rows = agentCommandGroups(list, trigger).flatMap(({ commands }) => commands);
    const row = chosenAgentCommand(rows, trigger, kept && { name: kept[0], row: kept[1] });
    return rows[row]?.name;
  };

  test("is the first one, but never one that only its description brought there", () => {
    expect(chosen("/", LIST)).toBe("/design");
    expect(chosen("/mod", LIST)).toBe("/model");
    expect(chosen("/screen", LIST)).toBeUndefined();
    expect(chosen("/dpl", LIST)).toBeUndefined();
  });

  test("stays by its name in a newer list, also when only its description fits", () => {
    expect(chosen("/design", LIST, ["/init", 3])).toBe("/init");
    expect(chosen("/", LIST, ["/zoom", 0])).toBe("/zoom");
  });

  test("when it is gone, the one in its place is, unless only its description fits", () => {
    expect(chosen("/", LIST, ["/gone", 1])).toBe("/zoom");
    expect(chosen("/", LIST, ["/gone", 99])).toBe("/acme:design");
    expect(chosen("/design", LIST, ["/gone", 3])).toBeUndefined();
  });

  test("moves around the list, and from nowhere to an end of it", () => {
    expect([nextRow(0, 1, 3), nextRow(2, 1, 3), nextRow(0, -1, 3)]).toEqual([1, 0, 2]);
    expect([nextRow(-1, 1, 3), nextRow(-1, -1, 3)]).toEqual([0, 2]);
  });

  test("with Claude Code's own list, another name takes its command and no other one", () => {
    const list = recorded();
    const taken = (draft: string) => {
      const trigger = agentCommandTrigger(draft)!;
      const rows = agentCommandGroups(list, trigger).flatMap(({ commands }) => commands);
      const row = rows[chosenAgentCommand(rows, trigger, undefined)];
      return row && takeAgentCommand(row, "run", draft, draft.length, trigger);
    };
    expect(taken("/cost")).toEqual({ draft: "", caret: 0, run: "/usage" });
    expect(taken("/settings")).toMatchObject({ draft: "/config ", run: undefined });
    expect(taken("/review")).toMatchObject({ draft: "/code-review ", run: undefined });
    // Rows whose description has the word are there, and none of them is taken.
    expect(names("/conversation", list)?.[0]?.[1]?.length).toBeGreaterThan(1);
    expect(taken("/conversation")).toBeUndefined();
  });
});

/** The answer recorded from Claude Code 2.1.358, as the Host daemon makes entries of it, with one that Sigo adds. */
function recorded(): readonly AgentCommand[] {
  const file = new URL(
    "../../../crates/sigo-conversations/tests/fixtures/conversations/claude/2.1.358/initialize_response.json",
    import.meta.url,
  );
  const answer: {
    response: {
      response: {
        commands: {
          name: string;
          description: string;
          argumentHint: string;
          aliases?: string[];
          builtin?: true;
          menuDescription?: string;
        }[];
      };
    };
  } = JSON.parse(readFileSync(file, "utf8"));
  return [
    command("/memory", 2, { description: "Edit CLAUDE.md files and memory settings" }),
    ...answer.response.response.commands.map((entry) =>
      command(`/${entry.name}`, entry.builtin ? 2 : 3, {
        description: entry.menuDescription ?? entry.description,
        hint: entry.argumentHint,
        aliases: (entry.aliases ?? []).map((name) => `/${name}`),
        ...(entry.menuDescription && { kind: 2 }),
      }),
    ),
  ];
}

describe("the menu", () => {
  const menu = (typed: string, list: AgentCommandList | undefined) =>
    agentCommandMenu(list, agentCommandTrigger(typed)!);
  const listed: AgentCommandList = { status: "listed", commands: LIST };
  const codex: AgentCommandList = { status: "listed", commands: [command("$design", 1)] };

  test("has the rows, or one line of words in their place", () => {
    expect(menu("/mod", listed)).toMatchObject({
      label: "Commands and skills",
      groups: [{ commands: [{ name: "/model" }] }],
      words: undefined,
    });
    expect(menu("/dpl", listed)).toEqual({
      label: "Commands and skills",
      groups: [],
      words: { text: "No command or skill matches /dpl.", busy: false, retry: false },
    });
    expect(menu("$dpl", codex)?.words?.text).toBe("No skill matches $dpl.");
    expect(menu("/", { status: "listed", commands: [] })?.words?.text).toBe(
      "No commands or skills.",
    );
    expect(menu("/", undefined)?.words).toEqual({
      text: "Loading commands and skills",
      busy: true,
      retry: false,
    });
    expect(menu("/", { status: "failed", reason: "It took too long." })?.words).toEqual({
      text: "Commands and skills did not load. It took too long.",
      busy: false,
      retry: true,
    });
  });

  test("is not there without a list for this terminal, or while `$` may be plain text", () => {
    expect(menu("/", { status: "unsupported" })).toBeUndefined();
    for (const list of [undefined, listed, { status: "failed", reason: "" } as const])
      expect(menu("$", list)).toBeUndefined();
    expect(menu("$", codex)?.label).toBe("Skills");
  });

  test("`$` reads the list once to learn whether it means anything", () => {
    const reads = (typed: string, list: AgentCommandList | undefined) =>
      readsAgentCommands(list, agentCommandTrigger(typed)!);
    expect([reads("/", listed), reads("$", undefined), reads("$", codex)]).toEqual([
      true,
      true,
      true,
    ]);
    expect(reads("$", listed)).toBe(false);
  });
});

describe("what a choice does", () => {
  const take = (
    entry: AgentCommand,
    draft: string,
    how: "run" | "complete" = "run",
    caret = draft.length,
  ) => takeAgentCommand(entry, how, draft, caret, agentCommandTrigger(draft.slice(0, caret))!);

  test("one of the agent's own commands that takes nothing runs", () => {
    expect(take(command("/model", 2), "/mo")).toEqual({ draft: "", caret: 0, run: "/model" });
  });

  test.each(["[instructions]", "[on|off]", "[auto|<tokens>]", "[model] [--level=<level>]"])(
    "it also runs when it can do without what it takes: %s",
    (hint) => {
      expect(take(command("/model", 2, { hint }), "/mo").run).toBe("/model");
    },
  );

  test.each([
    ["one that needs words", command("/rename", 2, { hint: "<name>" })],
    ["one that needs some of its words", command("/loop", 2, { hint: "[interval] <prompt>" })],
    ["one whose hint is not closed", command("/odd", 2, { hint: "[name" })],
    ["a skill", command("/design", 1)],
    ["one of its own skills", command("/dataviz", 2, { kind: 2 })],
    ["the person's own command", command("/ship", 3, { kind: 1 })],
    ["an entry of an older Host daemon", command("/model", 0, { kind: 0 })],
  ])("%s goes into the draft", (_, entry) => {
    expect(take(entry, "\uFF0Fx")).toEqual({
      draft: `${entry.name} `,
      caret: entry.name.length + 1,
      run: undefined,
    });
  });

  test("completing never runs, and words after the caret are not lost", () => {
    expect(take(command("/model", 2), "/mo", "complete").run).toBeUndefined();
    expect(take(command("/model", 2), "/mo the text", "run", 3)).toEqual({
      draft: "/model  the text",
      caret: 7,
      run: undefined,
    });
  });

  test("a skill in a sentence takes the place of its word only", () => {
    expect(take(command("$design", 1), "please run $de")).toEqual({
      draft: "please run $design ",
      caret: 19,
      run: undefined,
    });
  });
});

import { describe, expect, test } from "vitest";

import {
  agentCommandGroups,
  agentCommandSource,
  agentCommandTrigger,
  noAgentCommandWords,
  offeredAgentCommands,
  takeAgentCommand,
  type AgentCommand,
} from "./agent-commands.ts";

const command = (name: string, source: number, rest: Partial<AgentCommand> = {}): AgentCommand => ({
  name,
  description: "",
  hint: "",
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

  test("no match names what was typed", () => {
    expect(noAgentCommandWords({ mark: "/", typed: "dpl", start: 0 })).toBe(
      "No command or skill matches /dpl.",
    );
    expect(noAgentCommandWords({ mark: "$", typed: "dpl", start: 4 })).toBe(
      "No skill matches $dpl.",
    );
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

  test.each([
    ["one that takes something", command("/compact", 2, { hint: "[instructions]" })],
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

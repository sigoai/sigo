import {
  type AgentCommandGroup,
  type AgentCommandList,
  agentCommandMenu,
  type AgentCommandTrigger,
  agentCommandTrigger,
  type AgentCommandWords,
  chosenAgentCommand,
  newerAgentCommands,
  nextRow,
  readsAgentCommands,
  takeAgentCommand,
} from "@sigo/commands/agent";
import {
  type Accessor,
  computed,
  effect,
  keymap,
  linkedSignal,
  signal,
  untracked,
  type ViewRef,
} from "nsh";

import { type ChatCommand, type ChatCommands, COMMANDS_PROBLEM } from "./chat-state.ts";

/** The `/` and `$` menu over the message field (decision 0203). The field keeps the keyboard. */
export interface CommandMenu {
  readonly open: Accessor<boolean>;
  readonly label: Accessor<string>;
  /** What was typed, with its mark: another word starts the list from its top. */
  readonly typed: Accessor<string>;
  readonly groups: Accessor<readonly AgentCommandGroup[]>;
  /** In place of the list; null with one. */
  readonly words: Accessor<AgentCommandWords | null>;
  /** Name of the highlighted row; empty without one: no list, or rows that only their description brought there. */
  readonly selected: Accessor<string>;
  /** Its view, which the field names to a screen reader as the active one. */
  readonly selectedView: Accessor<ViewRef | null>;
  /** Says which command a view draws now, or null when it is gone. The list gives a view other commands. */
  readonly onRow: (view: ViewRef, name: string | null) => void;
  /** Puts the command into the field, or runs one that needs no more words. */
  readonly pick: (command: ChatCommand, how: "run" | "complete") => void;
  /** Picks the highlighted row; false without one. */
  readonly pickSelected: (how: "run" | "complete") => boolean;
  /** Reads a list again that did not load. Tab does the same. */
  readonly retry: () => void;
  readonly close: () => void;
}

export interface CommandMenuOptions {
  /** The field takes a message and has the keyboard. */
  readonly enabled: Accessor<boolean>;
  /** An input method composes in the field: the arrow keys and Tab are its own. */
  readonly composing: Accessor<boolean>;
  readonly draft: Accessor<string>;
  readonly caret: Accessor<number>;
  /** Whose list it is: another terminal, agent or folder has another one. */
  readonly owner: Accessor<string>;
  /** A command that takes nothing can go out now. */
  readonly runs: Accessor<boolean>;
  readonly read: () => Promise<ChatCommands>;
  readonly onWrite: (draft: string, caret: number) => void;
  readonly onRun: (command: string) => void;
}

type List = AgentCommandList;

const NOT_READ: List = { status: "failed", reason: "" };

function listOf({ commands, problem }: ChatCommands): List {
  if (problem === null) return { status: "listed", commands };
  return problem.reason === COMMANDS_PROBLEM.unsupported
    ? { status: "unsupported" }
    : { status: "failed", reason: problem.text };
}

export function createCommandMenu(options: CommandMenuOptions): CommandMenu {
  const { draft, caret } = options;
  const trigger = computed(() =>
    options.enabled() ? (agentCommandTrigger(draft().slice(0, caret())) ?? null) : null,
  );
  const typed = computed(() => {
    const word = trigger();
    return word ? word.mark + word.typed : "";
  });
  /** Esc closed the menu for the word that starts here, until there is another one. */
  const wordStart = computed(() => trigger()?.start ?? -1);
  const closed = linkedSignal(() => wordStart() < 0);

  const { list, retry } = createReader(options, trigger, () => choice.keep());
  const menu = computed(() => {
    const word = trigger();
    return word && !closed() ? (agentCommandMenu(list(), word) ?? null) : null;
  });
  const rows = computed(() => menu()?.groups.flatMap(({ commands }) => commands) ?? []);
  const words = computed(() => menu()?.words ?? null);
  const choice = createChoice(rows, trigger, typed);

  const pick: CommandMenu["pick"] = (command, how) => {
    const word = trigger();
    if (!word) return;
    const may = how === "run" && options.runs() ? "run" : "complete";
    const taken = takeAgentCommand(command, may, draft(), caret(), word);
    options.onWrite(taken.draft, taken.caret);
    if (taken.run !== undefined) options.onRun(taken.run);
  };
  const pickSelected: CommandMenu["pickSelected"] = (how) => {
    const command = rows()[choice.row()];
    if (command) pick(command, how);
    return command !== undefined;
  };

  const takes = computed(() => {
    if (options.composing()) return "nothing";
    if (rows().length > 0) return "rows";
    return words()?.retry ? "retry" : "nothing";
  });
  bindKeys(takes, { move: choice.move, complete: () => void pickSelected("complete"), retry });

  return {
    open: () => menu() !== null,
    label: () => menu()?.label ?? "",
    typed,
    groups: () => menu()?.groups ?? [],
    words,
    selected: choice.name,
    ...createRowViews(choice.name),
    pick,
    pickSelected,
    retry,
    close: () => closed.set(true),
  };
}

/** The list of the terminal, agent and folder that `owner` names; undefined until it is read. */
function createReader(
  { owner, read }: Pick<CommandMenuOptions, "owner" | "read">,
  trigger: Accessor<AgentCommandTrigger | null>,
  beforeNewer: () => void,
) {
  const kept = signal<{ readonly owner: string; readonly list: List } | null>(null);
  const attempt = signal(0);
  const list = computed(() => {
    const now = kept();
    return now?.owner === owner() ? now.list : undefined;
  });
  // Read each time a word starts, so a new command or skill shows up; the list from before stands
  // there meanwhile.
  const reads = computed(() => {
    const word = trigger();
    return word !== null && readsAgentCommands(list(), word);
  });
  effect(() => {
    const whose = owner();
    attempt();
    if (!reads()) return;
    let over = false;
    void read()
      .then(listOf)
      .catch(() => NOT_READ)
      .then((next) => {
        if (over) return;
        beforeNewer();
        kept.set({ owner: whose, list: newerAgentCommands(list(), next) });
      });
    return () => {
      over = true;
      if (untracked(list)?.status !== "listed") kept.set(null);
    };
  });
  const retry = () => {
    kept.set(null);
    attempt.update((count) => count + 1);
  };
  return { list, retry };
}

/** The highlighted row, for what is typed. */
function createChoice(
  rows: Accessor<readonly ChatCommand[]>,
  trigger: Accessor<AgentCommandTrigger | null>,
  typed: Accessor<string>,
) {
  const kept = linkedSignal(() => ({ typed: typed(), name: "", row: 0 }));
  const row = computed(() => {
    const word = trigger();
    const now = kept();
    return word ? chosenAgentCommand(rows(), word, now.name === "" ? undefined : now) : -1;
  });
  const choose = (at: number) => {
    const command = rows()[at];
    if (command) kept.set({ typed: typed(), name: command.name, row: at });
  };
  return {
    row,
    name: computed(() => rows()[row()]?.name ?? ""),
    /** A newer list is about to come: the row stays, also the first one, which nobody chose. */
    keep: () => choose(row()),
    move: (step: 1 | -1) => choose(nextRow(row(), step, rows().length)),
  };
}

function bindKeys(
  takes: Accessor<"rows" | "retry" | "nothing">,
  run: {
    readonly move: (step: 1 | -1) => void;
    readonly complete: () => void;
    readonly retry: () => void;
  },
) {
  effect(() => {
    const what = takes();
    if (what === "nothing") return;
    const how = { when: "always", forFocus: true } as const;
    const unbind =
      what === "retry"
        ? [keymap.bind("tab", run.retry, how)]
        : [
            keymap.bind("down", () => run.move(1), { ...how, repeat: true }),
            keymap.bind("up", () => run.move(-1), { ...how, repeat: true }),
            keymap.bind("tab", run.complete, how),
          ];
    return () => {
      for (const stop of unbind) stop();
    };
  });
}

/** Which view draws which command. It is kept here, because the list uses a view again for another one. */
function createRowViews(selected: Accessor<string>): Pick<CommandMenu, "selectedView" | "onRow"> {
  const names = signal<ReadonlyMap<ViewRef, string>>(new Map());
  return {
    selectedView: computed(() => [...names()].find(([, name]) => name === selected())?.[0] ?? null),
    onRow: (view, name) =>
      names.update((before) => {
        const after = new Map(before);
        if (name === null) after.delete(view);
        else after.set(view, name);
        return after;
      }),
  };
}

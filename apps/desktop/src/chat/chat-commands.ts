import {
  type AgentCommandGroup,
  agentCommandGroups,
  agentCommandTrigger,
  AGENT_COMMANDS_FAILED,
  AGENT_COMMANDS_LOADING,
  noAgentCommandWords,
  offeredAgentCommands,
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

import { type ChatCommand, type ChatCommands, COMMANDS_UNSUPPORTED } from "./chat-state.ts";

/** What stands in the menu while there is no list. */
export interface CommandMenuWords {
  readonly text: string;
  /** The list is on its way. */
  readonly busy: boolean;
  /** Reading it again may help. */
  readonly retry: boolean;
}

/** The `/` and `$` menu over the message field (decision 0201). The field keeps the keyboard. */
export interface CommandMenu {
  readonly open: Accessor<boolean>;
  readonly label: Accessor<string>;
  /** What was typed, with its mark: another word starts the list from its top. */
  readonly typed: Accessor<string>;
  readonly groups: Accessor<readonly AgentCommandGroup<ChatCommand>[]>;
  /** In place of the list; null with one. */
  readonly words: Accessor<CommandMenuWords | null>;
  /** Name of the highlighted row; empty without a list. */
  readonly selected: Accessor<string>;
  /** Its view, which the field names to a screen reader as the active one. */
  readonly selectedView: Accessor<ViewRef | null>;
  /** Says which view draws which command; the function it returns takes that back. */
  readonly addRow: (view: Accessor<ViewRef | null>, name: Accessor<string>) => () => void;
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

const NOT_READ: ChatCommands = { commands: [], problem: { reason: 1, text: "" } };

export function createCommandMenu(options: CommandMenuOptions): CommandMenu {
  const { draft, caret, owner } = options;
  const kept = signal<{ readonly owner: string; readonly list: ChatCommands } | null>(null);
  const attempt = signal(0);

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
  /** The row the person is on, for what is typed. It is kept by name: a newer list does not move it. */
  const choice = linkedSignal(() => ({ typed: typed(), name: "", row: 0 }));
  const list = computed(() => {
    const now = kept();
    return now?.owner === owner() ? now.list : null;
  });
  const offered = computed(() => {
    const [word, now] = [trigger(), list()];
    return word && now?.problem === null
      ? (offeredAgentCommands(now.commands, word) ?? null)
      : null;
  });

  // Read each time a word starts, so a new command or skill shows up; the list from before stands
  // there meanwhile. Whether `$` means anything for this agent is in the list itself.
  const reads = computed(() => {
    const word = trigger();
    if (!word) return false;
    return word.mark === "/" || offered() !== null || list()?.problem !== null;
  });
  effect(() => {
    const whose = owner();
    attempt();
    if (!reads()) return;
    let over = false;
    void options
      .read()
      .catch(() => NOT_READ)
      .then((next) => {
        if (over) return;
        // A list that is there is better than a read that fails behind it.
        if (next.problem !== null && list()?.problem === null) return;
        const name = selected();
        if (name !== "") choose(rowOf(name));
        kept.set({ owner: whose, list: next });
      });
    return () => {
      over = true;
      if (untracked(list)?.problem) kept.set(null);
    };
  });

  const open = computed(() => {
    const word = trigger();
    if (!word || closed()) return false;
    if (list()?.problem?.reason === COMMANDS_UNSUPPORTED) return false;
    return word.mark === "/" || offered() !== null;
  });
  const groups = computed(() => {
    const [word, commands] = [trigger(), offered()];
    return open() && word && commands ? agentCommandGroups(commands, word) : [];
  });
  const rows = computed(() => groups().flatMap(({ commands }) => commands));
  const rowOf = (name: string) => rows().findIndex((command) => command.name === name);
  const selected = computed(() => {
    const { name, row } = choice();
    if (name === "") return rows()[0]?.name ?? "";
    // A row that a newer list no longer has leaves its place to the one that is there now.
    return (rowOf(name) < 0 ? rows()[Math.min(row, rows().length - 1)]?.name : name) ?? "";
  });
  const words = computed<CommandMenuWords | null>(() => {
    const [word, now] = [trigger(), list()];
    if (!open() || !word || rows().length > 0) return null;
    if (now === null) return { text: AGENT_COMMANDS_LOADING, busy: true, retry: false };
    if (now.problem === null) return { text: noAgentCommandWords(word), busy: false, retry: false };
    return {
      text: `${AGENT_COMMANDS_FAILED} ${now.problem.text}`.trim(),
      busy: false,
      retry: true,
    };
  });

  const choose = (row: number) =>
    choice.set({ typed: typed(), name: rows()[row]?.name ?? "", row });
  const move = (step: number) => {
    const count = rows().length;
    choose((rowOf(selected()) + step + count) % count);
  };
  const pick: CommandMenu["pick"] = (command, how) => {
    const word = trigger();
    if (!word) return;
    const taken = takeAgentCommand(
      command,
      how === "run" && options.runs() ? "run" : "complete",
      draft(),
      caret(),
      word,
    );
    options.onWrite(taken.draft, taken.caret);
    if (taken.run !== undefined) options.onRun(taken.run);
  };
  const pickSelected: CommandMenu["pickSelected"] = (how) => {
    const command = rows()[rowOf(selected())];
    if (command) pick(command, how);
    return command !== undefined;
  };

  const retry = () => {
    kept.set(null);
    attempt.update((count) => count + 1);
  };

  const takes = computed(() => {
    if (options.composing()) return "nothing";
    if (rows().length > 0) return "rows";
    return words()?.retry ? "retry" : "nothing";
  });
  effect(() => {
    const what = takes();
    if (what === "nothing") return;
    const how = { when: "always", forFocus: true } as const;
    const unbind =
      what === "retry"
        ? [keymap.bind("tab", retry, how)]
        : [
            keymap.bind("down", () => move(1), { ...how, repeat: true }),
            keymap.bind("up", () => move(-1), { ...how, repeat: true }),
            keymap.bind("tab", () => void pickSelected("complete"), how),
          ];
    return () => {
      for (const stop of unbind) stop();
    };
  });

  const views = signal<
    readonly { readonly view: Accessor<ViewRef | null>; readonly name: Accessor<string> }[]
  >([]);
  const selectedView = computed(
    () =>
      views()
        .find(({ name }) => name() === selected())
        ?.view() ?? null,
  );

  return {
    open,
    label: () => (trigger()?.mark === "$" ? "Skills" : "Commands and skills"),
    typed,
    groups,
    words,
    selected,
    selectedView,
    addRow: (view, name) => {
      const row = { view, name };
      views.update((all) => [...all, row]);
      return () => views.update((all) => all.filter((one) => one !== row));
    },
    pick,
    pickSelected,
    retry,
    close: () => closed.set(true),
  };
}

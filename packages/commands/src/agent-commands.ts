// The `/` and `$` list of a Chat view: the commands and skills of an agent, which Sigo only lists (decision 0203). They
// are not Sigo's own Commands. When the list opens, what it shows, in which order, and what a choice does are the same
// on every client; only the drawing is theirs.

/** An entry as the Host daemon sends it (`sigo.chat.v1.ChatCommand`). */
export interface AgentCommand {
  /** With its mark: `/model`, `$playwright`. */
  readonly name: string;
  readonly description: string;
  /** What it takes after its name: `<file>`, or `[file]` when it can do without; empty when nothing. */
  readonly hint: string;
  /** Other names it answers to, with their mark; none from an older Host daemon. */
  readonly aliases: readonly string[];
  /** `AGENT_COMMAND_KIND`; 0 from an older Host daemon. */
  readonly kind: number;
  /** `AGENT_COMMAND_SOURCE`; 0 from an older Host daemon. */
  readonly source: number;
}

/** `ChatCommandKind` on the wire. */
export const AGENT_COMMAND_KIND = { command: 1, skill: 2 } as const;
/** `ChatCommandSource` on the wire. */
export const AGENT_COMMAND_SOURCE = {
  project: 1,
  builtin: 2,
  personal: 3,
  plugin: 4,
  system: 5,
} as const;

const GROUPS = ["Project", "Commands", "Personal", "Plugins"] as const;
export type AgentCommandGroupName = (typeof GROUPS)[number];

const SOURCES: ReadonlyMap<
  number,
  { readonly label: string; readonly group: AgentCommandGroupName }
> = new Map([
  [AGENT_COMMAND_SOURCE.project, { label: "Project", group: "Project" }],
  [AGENT_COMMAND_SOURCE.builtin, { label: "Built-in", group: "Commands" }],
  [AGENT_COMMAND_SOURCE.personal, { label: "Personal", group: "Personal" }],
  [AGENT_COMMAND_SOURCE.plugin, { label: "Plugin", group: "Plugins" }],
  [AGENT_COMMAND_SOURCE.system, { label: "System", group: "Personal" }],
]);

/** The word at the caret that opens the list. */
export interface AgentCommandTrigger {
  readonly mark: "/" | "$";
  /** What follows the mark, without what an input method puts in while it composes. */
  readonly typed: string;
  /** Where the word starts in the draft. */
  readonly start: number;
}

/** A group of the list. Without a name it is the one ranked list, or entries that do not say where they come from. */
export interface AgentCommandGroup<C extends AgentCommand = AgentCommand> {
  readonly name: AgentCommandGroupName | undefined;
  readonly commands: readonly C[];
}

/** What the Pinyin keyboard of iOS puts between the syllables that it still composes; it is gone from the final text. */
const SYLLABLE_SPACE = /\u2006/g;
/** `/`, also the full-width one of a Chinese keyboard, right at the start of a message, or `$` at the start of a word. */
const WORD = /(?:^([/\uFF0F])|(?:^|\s)(\$))((?:\S|\u2006)*)$/;

export function agentCommandTrigger(beforeCaret: string): AgentCommandTrigger | undefined {
  const match = WORD.exec(beforeCaret);
  if (!match) return undefined;
  const typed = match[3] ?? "";
  return {
    mark: match[2] ? "$" : "/",
    typed: typed.replace(SYLLABLE_SPACE, ""),
    start: beforeCaret.length - typed.length - 1,
  };
}

/**
 * What the list offers for `trigger`; none when the trigger is plain text for this agent. `$` is one only for an agent
 * whose own entries are written with it.
 */
export function offeredAgentCommands<C extends AgentCommand>(
  commands: readonly C[],
  { mark }: Pick<AgentCommandTrigger, "mark">,
): readonly C[] | undefined {
  if (mark === "/") return commands;
  const skills = commands.filter(({ name }) => name.startsWith("$"));
  return skills.length > 0 ? skills : undefined;
}

/**
 * The list for `trigger`: groups while nothing is typed, then one ranked list: names, then other names, then
 * descriptions, and an exact name before all. It is empty when nothing fits.
 */
export function agentCommandGroups<C extends AgentCommand>(
  commands: readonly C[],
  trigger: AgentCommandTrigger,
): readonly AgentCommandGroup<C>[] {
  const inOrder = [...(offeredAgentCommands(commands, trigger) ?? [])].sort(
    (a, b) => groupRank(a) - groupRank(b) || compareNames(a, b),
  );
  const typed = trigger.typed.toLowerCase();
  if (typed === "") {
    return [...GROUPS, undefined]
      .map((name) => ({
        name,
        commands: inOrder.filter(({ source }) => SOURCES.get(source)?.group === name),
      }))
      .filter((group) => group.commands.length > 0);
  }
  const ranked = inOrder
    .map((command) => ({ command, fit: fitOf(command, typed) }))
    .filter(({ fit }) => fit < FITS.length)
    .sort((a, b) => a.fit - b.fit)
    .map(({ command }) => command);
  return ranked.length > 0 ? [{ name: undefined, commands: ranked }] : [];
}

/** How a command can fit what was typed, the best first. */
const FITS: readonly ((command: AgentCommand, typed: string) => boolean)[] = [
  (command, typed) => bareName(command.name) === typed,
  ({ aliases }, typed) => aliases.some((alias) => bareName(alias) === typed),
  (command, typed) => bareName(command.name).startsWith(typed),
  (command, typed) => bareName(command.name).includes(typed),
  ({ aliases }, typed) => aliases.some((alias) => bareName(alias).includes(typed)),
  ({ description }, typed) => description.toLowerCase().includes(typed),
];
const BY_DESCRIPTION = FITS.length - 1;

/** The place in `FITS`; its length when nothing fits. */
function fitOf(command: AgentCommand, typed: string): number {
  const fit = FITS.findIndex((fits) => fits(command, typed));
  return fit < 0 ? FITS.length : fit;
}

/** The row the person is on. It is kept by name, so a newer list does not move it. */
export interface KeptAgentCommand {
  readonly name: string;
  readonly row: number;
}

/**
 * The highlighted one of `rows`, which are those for `trigger`; -1 for none. Without `kept` it is the first, and when
 * the kept one is gone, the one in its place. A row that fits only by its description is highlighted only when the
 * person moves to it: Return would run something else than what is written.
 */
export function chosenAgentCommand(
  rows: readonly AgentCommand[],
  { typed }: Pick<AgentCommandTrigger, "typed">,
  kept: KeptAgentCommand | undefined,
): number {
  const same = kept ? rows.findIndex(({ name }) => name === kept.name) : -1;
  if (same >= 0) return same;
  const row = Math.min(kept?.row ?? 0, rows.length - 1);
  const command = rows[row];
  return command && fitOf(command, typed.toLowerCase()) < BY_DESCRIPTION ? row : -1;
}

/** Where an arrow key leads in a list of `count` rows, around its ends; `row` is -1 while none is highlighted. */
export function nextRow(row: number, step: 1 | -1, count: number): number {
  if (row < 0) return step > 0 ? 0 : count - 1;
  return (row + step + count) % count;
}

/** Where it comes from, in the words of its row; empty when an older Host daemon did not say. */
export function agentCommandSource({ source }: Pick<AgentCommand, "source">): string {
  return SOURCES.get(source)?.label ?? "";
}

/** What a choice does to the draft. */
export interface TakenAgentCommand {
  readonly draft: string;
  readonly caret: number;
  /** Sent at once in a message of its own, without what else is in the draft; undefined when nothing is sent. */
  readonly run: string | undefined;
}

/**
 * Puts `command` in the place of the typed word. With `run`, one of the agent's own commands that needs no words is sent
 * instead. A skill never is, nor an entry that does not say what it is.
 */
export function takeAgentCommand(
  command: AgentCommand,
  how: "run" | "complete",
  draft: string,
  caret: number,
  { start }: Pick<AgentCommandTrigger, "start">,
): TakenAgentCommand {
  const before = draft.slice(0, start);
  const after = draft.slice(caret);
  const runs =
    how === "run" &&
    command.kind === AGENT_COMMAND_KIND.command &&
    command.source === AGENT_COMMAND_SOURCE.builtin &&
    needsNoWords(command) &&
    `${before}${after}`.trim() === "";
  if (runs) return { draft: "", caret: 0, run: command.name };
  const put = `${before}${command.name} `;
  return { draft: put + after, caret: put.length, run: undefined };
}

/** All that the command takes stands in brackets, as in `[model] [--level=<level>]`. */
function needsNoWords({ hint }: AgentCommand): boolean {
  let depth = 0;
  for (const letter of hint) {
    if (letter === "[") depth += 1;
    else if (letter === "]") depth -= 1;
    else if (depth === 0 && letter !== " ") return false;
  }
  return depth === 0;
}

/**
 * What reading the list came to.
 * - `listed`: the list, also when it is empty.
 * - `failed`: reading it again may work; `reason` is one sentence.
 * - `unsupported`: there is no list for this terminal, such as one on a remote machine.
 */
export type AgentCommandList<C extends AgentCommand = AgentCommand> =
  | { readonly status: "listed"; readonly commands: readonly C[] }
  | { readonly status: "failed"; readonly reason: string }
  | { readonly status: "unsupported" };

/** One line in place of a list. */
export interface AgentCommandWords {
  readonly text: string;
  /** The list is on its way. */
  readonly busy: boolean;
  /** Reading it again may help. */
  readonly retry: boolean;
}

export interface AgentCommandMenu<C extends AgentCommand = AgentCommand> {
  readonly label: "Commands and skills" | "Skills";
  readonly groups: readonly AgentCommandGroup<C>[];
  /** Undefined with rows. */
  readonly words: AgentCommandWords | undefined;
}

/** Whether a word reads the list when it starts. Whether `$` means anything for this agent is in the list itself. */
export function readsAgentCommands(
  list: AgentCommandList | undefined,
  trigger: Pick<AgentCommandTrigger, "mark">,
): boolean {
  return list?.status !== "listed" || offeredAgentCommands(list.commands, trigger) !== undefined;
}

/** The list to show after a read: one that is there is better than a read that failed behind it. */
export function newerAgentCommands<C extends AgentCommand>(
  shown: AgentCommandList<C> | undefined,
  read: AgentCommandList<C>,
): AgentCommandList<C> {
  return shown?.status === "listed" && read.status !== "listed" ? shown : read;
}

/** The menu for `trigger`, with `list` undefined until it is read. Undefined when the word is plain text. */
export function agentCommandMenu<C extends AgentCommand>(
  list: AgentCommandList<C> | undefined,
  trigger: AgentCommandTrigger,
): AgentCommandMenu<C> | undefined {
  if (list?.status === "unsupported") return undefined;
  const offered =
    list?.status === "listed" ? offeredAgentCommands(list.commands, trigger) : undefined;
  // Until the list says that this agent writes skills with `$`, it is plain text.
  if (trigger.mark === "$" && !offered) return undefined;
  const groups = offered ? agentCommandGroups(offered, trigger) : [];
  return {
    label: trigger.mark === "$" ? "Skills" : "Commands and skills",
    groups,
    words: groups.length > 0 ? undefined : wordsFor(list, trigger),
  };
}

function wordsFor(
  list: Exclude<AgentCommandList, { status: "unsupported" }> | undefined,
  { mark, typed }: AgentCommandTrigger,
): AgentCommandWords {
  if (!list) return { text: "Loading commands and skills", busy: true, retry: false };
  if (list.status === "failed") {
    const text = `Commands and skills did not load. ${list.reason}`.trim();
    return { text, busy: false, retry: true };
  }
  const what = mark === "$" ? "No skill" : "No command or skill";
  const text = typed === "" ? "No commands or skills." : `${what} matches ${mark}${typed}.`;
  return { text, busy: false, retry: false };
}

function groupRank({ source }: AgentCommand): number {
  const group = SOURCES.get(source)?.group;
  return group === undefined ? GROUPS.length : GROUPS.indexOf(group);
}

function bareName(name: string): string {
  return name.slice(1).toLowerCase();
}

/** The same order on every client, so not by the device's language. */
function compareNames(a: AgentCommand, b: AgentCommand): number {
  const [left, right] = [bareName(a.name), bareName(b.name)];
  return left < right ? -1 : left > right ? 1 : 0;
}

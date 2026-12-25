// The `/` and `$` list of a Chat view: the commands and skills of an agent, which Sigo only lists (decision 0200). They
// are not Sigo's own Commands. When the list opens, what it shows, in which order, and what a choice does are the same
// on every client; only the drawing is theirs.

/** An entry as the Host daemon sends it (`sigo.chat.v1.ChatCommand`). */
export interface AgentCommand {
  /** With its mark: `/model`, `$playwright`. */
  readonly name: string;
  readonly description: string;
  /** What it takes after its name: `[file]`; empty when nothing. */
  readonly hint: string;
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
  /** What follows the mark, as it was typed. */
  readonly typed: string;
  /** Where the word starts in the draft. */
  readonly start: number;
}

/** A group of the list. Without a name it is the one ranked list, or entries that do not say where they come from. */
export interface AgentCommandGroup<C extends AgentCommand = AgentCommand> {
  readonly name: AgentCommandGroupName | undefined;
  readonly commands: readonly C[];
}

/** `/`, also the full-width one of a Chinese keyboard, right at the start of a message, or `$` at the start of a word. */
const WORD = /(?:^([/\uFF0F])|(?:^|\s)(\$))(\S*)$/;

export function agentCommandTrigger(beforeCaret: string): AgentCommandTrigger | undefined {
  const match = WORD.exec(beforeCaret);
  if (!match) return undefined;
  const typed = match[3] ?? "";
  return { mark: match[2] ? "$" : "/", typed, start: beforeCaret.length - typed.length - 1 };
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
 * The list for `trigger`: groups while nothing is typed, then one ranked list. It is empty when nothing fits.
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
  const tiers: [C[], C[], C[]] = [[], [], []];
  for (const command of inOrder) {
    const at = bareName(command).indexOf(typed);
    if (at === 0) tiers[0].push(command);
    else if (at > 0) tiers[1].push(command);
    else if (command.description.toLowerCase().includes(typed)) tiers[2].push(command);
  }
  const ranked = tiers.flat();
  return ranked.length > 0 ? [{ name: undefined, commands: ranked }] : [];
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
 * Puts `command` in the place of the typed word. With `run`, one of the agent's own commands that takes nothing is sent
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
    command.hint === "" &&
    `${before}${after}`.trim() === "";
  if (runs) return { draft: "", caret: 0, run: command.name };
  const put = `${before}${command.name} `;
  return { draft: put + after, caret: put.length, run: undefined };
}

export const AGENT_COMMANDS_LOADING = "Loading commands and skills";
export const AGENT_COMMANDS_FAILED = "Commands and skills did not load.";

export function noAgentCommandWords({ mark, typed }: AgentCommandTrigger): string {
  if (typed === "") return "No commands or skills.";
  return `${mark === "$" ? "No skill" : "No command or skill"} matches ${mark}${typed}.`;
}

function groupRank({ source }: AgentCommand): number {
  const group = SOURCES.get(source)?.group;
  return group === undefined ? GROUPS.length : GROUPS.indexOf(group);
}

function bareName({ name }: AgentCommand): string {
  return name.slice(1).toLowerCase();
}

/** The same order on every client, so not by the device's language. */
function compareNames(a: AgentCommand, b: AgentCommand): number {
  const [left, right] = [bareName(a), bareName(b)];
  return left < right ? -1 : left > right ? 1 : 0;
}

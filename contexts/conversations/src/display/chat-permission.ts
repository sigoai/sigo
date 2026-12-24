import type { ConversationAsk, ConversationEntry } from "../contract.ts";
import { toolRow } from "./chat-tools.ts";
import { callVerb } from "./chat-verbs.ts";
import type { ChatTool } from "./chat-view-types.ts";

/** A waiting permission request, for the request card (decision 0131). */
export interface ChatPermission {
  /** As the adapter words it: from a permission hook or screen detector. */
  readonly question: string;
  /** The options in order, then what Esc answers; each key is typed into the terminal to answer. */
  readonly options: readonly ChatPromptOption[];
  /** The tool it asks about, opened to the change an edit would make. */
  readonly tool?: ChatTool | undefined;
  /** The conversation entry that asks; absent when the request comes from a screen. */
  readonly source?: string | undefined;
}

/** Structured permission prompt shape shared by Chat and Inbox request cards (ADR-0086, SIGO-1036). */
export interface PermissionPromptInput {
  readonly question: string;
  readonly command?: string | undefined;
  readonly options: readonly { readonly key: string; readonly text: string }[];
  readonly escape?: string | undefined;
}

/**
 * Formats a command-only permission prompt (from a hook or screen detector) into the canonical
 * `ChatPermission` shape used by both Chat and Inbox `RequestCard` views (decision 0131, SIGO-1036).
 */
export function permissionPromptCard(
  id: string,
  permission: PermissionPromptInput,
): ChatPermission {
  const options = [
    ...permission.options,
    ...(permission.escape === undefined ? [] : [{ key: "esc", text: permission.escape }]),
  ];
  if (permission.command === undefined) return { question: permission.question, options };
  // A hook or screen detector names no call, only the command: every line of it, open, so nothing
  // that would run is out of sight.
  const lines = permission.command.split("\n");
  const tool: ChatTool = {
    id: `${id}:command`,
    kind: "command",
    label: lines[0] ?? "",
    block: {
      label: "Command",
      lines: lines.map((text, index) => ({
        parts: [{ text: index === 0 ? "$ " : "  ", tone: "comment" as const }, { text }],
      })),
    },
    defaultExpanded: true,
  };
  return { question: permission.question, options, tool };
}

/**
 * Entry ids that the computer gives questions it read from a screen. They count per connection, so they name no
 * question: `promptIdentity` uses the content instead, as the computer does (`question_name` in `sigo-conversations`).
 */
const SCREEN_PERMISSION = "screen-permission-";

/** How far a hook's permission report and core's blocked time may lie apart and still be the same request. */
const ASKED_NEAR_MS = 30_000;

/**
 * What the newest permission request offers, while the terminal's Inbox entry waits on it; undefined for any other
 * request, or one this conversation has not caught up with yet. When core's `status.msg` matches the permission's
 * question they pair directly; otherwise (for example a hook that cannot name it to core), nothing in the
 * conversation may have happened after it (an entry written late but dated before it does not count), and it must be
 * asked within moments of core seeing the agent blocked.
 */
export function chatPermission(
  entries: readonly ConversationEntry[],
  question: string | null | undefined,
  blockedAt?: number,
): ChatPermission | undefined {
  const index = entries.findLastIndex((entry) => entry.kind === "permission");
  const asked = entries[index];
  if (asked?.kind !== "permission") return undefined;
  const at = asked.at === undefined ? Number.NaN : Date.parse(asked.at);
  const hooked =
    blockedAt !== undefined &&
    Math.abs(at - blockedAt) <= ASKED_NEAR_MS &&
    entries.slice(index + 1).every((entry) => entry.at !== undefined && Date.parse(entry.at) <= at);
  if (asked.question !== question && !hooked) return undefined;
  const options = [
    ...asked.options,
    ...(asked.escape === undefined ? [] : [{ key: "esc", text: asked.escape }]),
  ];
  const call = entries.find(
    (entry) => entry.kind === "tool_call" && entry.toolUseId === asked.toolUseId,
  );
  if (call?.kind !== "tool_call") {
    if (asked.files)
      return {
        question: asked.question,
        options,
        tool: filesTool(asked.id, asked.files),
        source: asked.id,
      };
    return {
      ...permissionPromptCard(asked.id, asked),
      ...(!asked.id.startsWith(SCREEN_PERMISSION) && { source: asked.id }),
    };
  }
  // The change is shown as if made: the row's diff body, without a status (the card is the status) or a way to open
  // the file, which does not have the change yet.
  const change = asked.hunks && {
    id: `${asked.id}:change`,
    kind: "tool_result" as const,
    toolUseId: asked.toolUseId,
    status: "done" as const,
    text: "",
    lineCount: 0,
    hunks: asked.hunks,
    added: asked.added ?? 0,
    removed: asked.removed ?? 0,
  };
  const { status: _status, block, ...row } = toolRow(call, change, false);
  const body = block && (({ open: _open, ...rest }) => rest)(block);
  return {
    question: asked.question,
    options,
    // It has not run yet: the card asks to do it, so its verb is the plain form (decision 0151).
    tool: {
      ...row,
      label: callVerb(call, "asked") ?? row.label,
      ...(body && { block: body, defaultExpanded: true }),
    },
    source: asked.id,
  };
}

/**
 * A change a hook reported, before it is made: one edit row naming the files, opened to each file's lines under its
 * name. The lines carry no numbers, since a change not yet made has none.
 */
function filesTool(
  id: string,
  files: NonNullable<Extract<ConversationEntry, { kind: "permission" }>["files"]>,
): ChatTool {
  let added = 0;
  let removed = 0;
  const lines = files.flatMap((file) => {
    const name = file.moveTo ? `${file.path} → ${file.moveTo}` : file.path;
    const title =
      file.change === "update" ? name : `${name} (${file.change === "add" ? "new" : "deleted"})`;
    const rows = file.lines.map((line) => {
      if (line.startsWith("@@"))
        return {
          num: "",
          sign: " " as const,
          hunk: true,
          parts: [{ text: line, tone: "comment" as const }],
        };
      const sign = line.startsWith("+")
        ? ("+" as const)
        : line.startsWith("-")
          ? ("-" as const)
          : (" " as const);
      if (sign === "+") added += 1;
      if (sign === "-") removed += 1;
      return { num: "", sign, parts: [{ text: line.slice(1) }] };
    });
    return [
      {
        num: "",
        sign: " " as const,
        hunk: true,
        parts: [{ text: title, tone: "caption" as const }],
      },
      ...rows,
    ];
  });
  return {
    id: `${id}:change`,
    kind: "edit",
    label: "Edit",
    summary: files.length === 1 && files[0] ? files[0].path : `${files.length} files`,
    counts: { added, removed },
    block: { label: "Changes", lines },
    defaultExpanded: true,
  };
}

/** The newest call of a question tool that has no result yet. */
function openQuestion(entries: readonly ConversationEntry[]) {
  const asked = entries.findLast((entry) => entry.kind === "tool_call" && entry.ask !== undefined);
  if (asked?.kind !== "tool_call" || !asked.ask) return undefined;
  const answered = entries.some(
    (entry) => entry.kind === "tool_result" && entry.toolUseId === asked.toolUseId,
  );
  return answered ? undefined : { ask: asked.ask, source: asked.id };
}

/**
 * The question Claude Code's question tool waits on (decision 0119 §6): its newest call that has no result yet.
 * Undefined once it is answered, or when the conversation has not caught up with it.
 */
export function chatQuestion(entries: readonly ConversationEntry[]): ConversationAsk | undefined {
  return openQuestion(entries)?.ask;
}

/**
 * A question the agent asked in a message without stopping for it (Codex's `request_user_input_async`, decision 0131):
 * open while the agent works on the turn that asked it and nobody has written since. Codex never reports it to Inbox
 * and drops it when the turn ends, so the card shows it from the conversation alone, and an answer names its message
 * (`asked`) instead of an Inbox request. shortcut: a turn that ends and another that starts without a user message
 * (none seen yet) would show it again; mark turn ends in the conversation if one turns up.
 */
export function chatAsked(
  entries: readonly ConversationEntry[],
  working: boolean,
): ChatPrompt | undefined {
  if (!working) return undefined;
  const index = entries.findLastIndex(
    (entry) =>
      (entry.kind === "assistant" && entry.ask !== undefined) ||
      entry.kind === "user" ||
      entry.kind === "new_conversation",
  );
  const asked = entries[index];
  if (asked?.kind !== "assistant" || !asked.ask) return undefined;
  return { ...questionPrompt(asked.ask), asked: asked.id };
}

/** One pick on the request card: `key` is its keycap, and what 1-9 picks. */
export interface ChatPromptOption {
  readonly key: string;
  /** What is pressed to answer, in order, as the agent's adapter says; absent, `key` alone. */
  readonly keys?: readonly string[] | undefined;
  readonly text: string;
  readonly description?: string | undefined;
  /** `Other reply…`: opens the terminal, where the agent takes typed text, instead of sending `key`. */
  readonly opensTerminal?: boolean | undefined;
}

/** One of several questions on the card (decision 0141); `multiple`: it takes several answers before moving on. */
export interface ChatPromptQuestion {
  readonly header?: string | undefined;
  readonly question: string;
  readonly options: readonly ChatPromptOption[];
  readonly multiple?: true | undefined;
}

/**
 * The request card's content (decision 0131): one shape whichever agent asks. Each agent's adapter reports what it
 * knows as conversation entries (a hook's or screen detector's `permission`, a question tool's `ask`); this is the
 * only reading of them, so clients draw the card without knowing the agent.
 */
export interface ChatPrompt {
  readonly question: string;
  readonly header?: string | undefined;
  /** Absent: the card offers bare keys on the terminal's last lines. */
  readonly options?: readonly ChatPromptOption[] | undefined;
  /** The tool a permission request asks about, opened to its change. */
  readonly tool?: ChatTool | undefined;
  /** The options are only in the terminal: several questions, or several answers, whose keys the adapter did not name. */
  readonly inTerminal?: true | undefined;
  /**
   * Several questions answered together (decision 0141): the card asks each in turn and keeps the picks, then sends
   * `chatAnswerKeys` once the last is answered, so nothing reaches the terminal while the user is still choosing.
   */
  readonly questions?: readonly ChatPromptQuestion[] | undefined;
  /** Keys around the picks, as the adapter names them: before the first, after a multiple choice's, after the last. */
  readonly start?: readonly string[] | undefined;
  readonly next?: readonly string[] | undefined;
  readonly submit?: readonly string[] | undefined;
  /**
   * The message of a question the agent did not stop for (`chatAsked`): answered through the conversation, which
   * checks it is still open, instead of through Quick reply, which needs an Inbox request.
   */
  readonly asked?: string | undefined;
  /** The conversation entry that asks; absent when the request comes from a screen or only from Inbox. */
  readonly source?: string | undefined;
}

/**
 * Tells one question from another, so that an answer never reaches a question that was not on screen: an agent can ask
 * again within one blocked state, which Inbox reports as one request. Made from content only, so every device names the
 * same question alike. Undefined while the card knows no more than Inbox's own words.
 */
export function promptIdentity(prompt: ChatPrompt): string | undefined {
  if (!prompt.options && !prompt.questions && !prompt.inTerminal) return undefined;
  const lines = prompt.tool?.block?.lines.map(({ parts }) =>
    parts.map(({ text }) => text).join(""),
  );
  return JSON.stringify([
    prompt.source ?? lines ?? null,
    prompt.question,
    prompt.options ?? null,
    prompt.questions ?? null,
  ]);
}

/**
 * What the card shows while the terminal's Inbox entry waits: a permission request the conversation knows of, else
 * the question tool's question, else the Inbox's own words with no options. `entries` is undefined while the
 * conversation is not open.
 */
export function chatPrompt(
  entries: readonly ConversationEntry[] | undefined,
  inbox: {
    readonly message?: string | null | undefined;
    readonly title: string;
    readonly blockedAt?: number | undefined;
    readonly permission?: PermissionPromptInput | undefined;
  },
): ChatPrompt {
  const said = inbox.message ?? inbox.title;
  const permission = entries && chatPermission(entries, inbox.message, inbox.blockedAt);
  if (permission) return permission;
  if (inbox.permission) {
    return permissionPromptCard(`inbox-permission-${inbox.blockedAt ?? 0}`, inbox.permission);
  }
  const open = entries && openQuestion(entries);
  return open ? { ...questionPrompt(open.ask), source: open.source } : { question: said };
}

function questionPrompt(ask: ConversationAsk): ChatPrompt {
  const head = { question: ask.question, ...(ask.header && { header: ask.header }) };
  if (ask.questions)
    return {
      ...head,
      questions: ask.questions.map((question) => ({
        ...(question.header && { header: question.header }),
        question: question.question,
        options: chatQuestionOptions(question),
        ...(question.multiple && { multiple: true as const }),
      })),
      ...(ask.start && { start: ask.start }),
      ...(ask.next && { next: ask.next }),
      ...(ask.submit && { submit: ask.submit }),
    };
  return ask.several
    ? { ...head, inTerminal: true as const }
    : { ...head, options: chatQuestionOptions(ask) };
}

/**
 * What answers several questions (decision 0141): `start`, then each question's picks (option keys, in the order the
 * question lists them) with a multiple choice's followed by `next`, then `submit`. `picks[i]` holds question i's.
 */
export function chatAnswerKeys(
  prompt: ChatPrompt,
  picks: readonly (readonly string[])[],
): string[] {
  const questions = prompt.questions ?? [];
  const answered = questions.flatMap((question, index) => {
    const chosen = question.options.filter((option) => picks[index]?.includes(option.key));
    const keys = chosen.flatMap((option) => option.keys ?? [option.key]);
    return question.multiple ? keys.concat(prompt.next ?? []) : keys;
  });
  return [...(prompt.start ?? []), ...answered, ...(prompt.submit ?? [])];
}

/**
 * A question's options as the request card's rows, keyed `1`-`n`, then `Other reply…`, which opens the terminal. Each
 * is answered with the keys its adapter chose, or its number (Claude Code).
 */
export function chatQuestionOptions(ask: Pick<ConversationAsk, "options">): ChatPromptOption[] {
  return [
    ...ask.options.map((option, index) => ({
      key: String(index + 1),
      ...(option.keys && { keys: option.keys }),
      text: option.label,
      description: option.description,
      // Agents number nine options at most; the rest are picked in the terminal.
      ...(index >= 9 && !option.keys && { opensTerminal: true }),
    })),
    { key: String(ask.options.length + 1), text: "Other reply…", opensTerminal: true },
  ];
}

/** What pressing `key` on the card sends, in order: its option's keys, else the key alone. */
export function chatPromptKeys(prompt: ChatPrompt, key: string): readonly string[] {
  return prompt.options?.find((option) => option.key === key)?.keys ?? [key];
}

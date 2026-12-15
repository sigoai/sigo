import { setTimeout as sleep } from "node:timers/promises";

import type {
  BotTerminalRef,
  QuestionDecisionOption,
  QuestionDecisionQuestion,
} from "@sigo/bots/contract";
import type { RunAsked } from "@sigo/bots/server";
import {
  readConversationPrompt,
  type ChatPrompt,
  type ChatPromptOption,
  type ChatPromptQuestion,
} from "@sigo/conversations/server";
import type { CoreSessions } from "@sigo/environment/server";
import { isQuickReplySequenceKey, type QuickReplySequenceKey } from "@sigo/terminals/contract";

import { conversationTerminalFacts } from "./conversations-channel.ts";

/** Between keys of one answer, as Quick reply paces them: an agent's TUI reads a burst as one paste. */
const RUN_KEY_PAUSE_MS = 250;

/** Only keys a Run's terminal can be pressed with; undefined when any is another. */
function runKeys(keys: readonly string[] | undefined): QuickReplySequenceKey[] | undefined {
  const pressed = keys?.filter(isQuickReplySequenceKey) ?? [];
  return pressed.length > 0 && pressed.length <= 4 && pressed.length === keys?.length
    ? pressed
    : undefined;
}

function runOption(option: ChatPromptOption): QuestionDecisionOption | undefined {
  const keys = runKeys(option.keys ?? [option.key]);
  // Only `Other` may lack keys: it takes a typed reply, which goes in without them.
  if (!keys && !option.opensTerminal) return undefined;
  return {
    key: option.key.slice(0, 8),
    label: option.text.slice(0, 240),
    ...(option.description && { description: option.description.slice(0, 400) }),
    ...(keys && { keys }),
    ...(option.opensTerminal && { typed: true }),
  };
}

function runQuestion(question: ChatPromptQuestion): QuestionDecisionQuestion | undefined {
  const options = runOptions(question.options);
  return (
    options && {
      ...(question.header && { header: question.header.slice(0, 60) }),
      question: question.question.slice(0, 2000),
      options,
      ...(question.multiple && { multiple: true }),
    }
  );
}

function runOptions(options: readonly ChatPromptOption[]): QuestionDecisionOption[] | undefined {
  const mapped = options.slice(0, 10).map(runOption);
  return mapped.every((option) => option !== undefined) ? mapped : undefined;
}

/**
 * A Run's prompt in the Bot card's shape (decision 0141), from what Chat makes of its agent's conversation: the
 * agent's own options and the keys that pick them. Undefined when Chat has no options for it (they are only in the
 * terminal, or it names none), or names a key a Run's terminal cannot be pressed with.
 */
export function runAsked(
  prompt: ChatPrompt,
): { readonly question: string; readonly asked: RunAsked } | undefined {
  if (prompt.inTerminal) return undefined;
  const header = prompt.header?.slice(0, 60);
  const around = {
    ...(prompt.start && { start: runKeys(prompt.start) }),
    ...(prompt.next && { next: runKeys(prompt.next) }),
    ...(prompt.submit && { submit: runKeys(prompt.submit) }),
  };
  if (Object.values(around).some((keys) => keys === undefined)) return undefined;
  if (prompt.questions) {
    const questions = prompt.questions.slice(0, 8).map(runQuestion);
    if (questions.length < 2 || !questions.every((question) => question !== undefined))
      return undefined;
    return {
      question: prompt.question,
      asked: { ...(header && { header }), options: [], questions, ...around },
    };
  }
  const options = prompt.options && runOptions(prompt.options);
  if (!options || options.length === 0) return undefined;
  return { question: prompt.question, asked: { ...(header && { header }), options } };
}

/**
 * What a Run's agent asks, as its adapter reports it in the conversation Chat reads (decision 0141); undefined for an
 * agent Sigo cannot read, whose options are then read from the prompt's text.
 */
export async function readRunAsked(
  sources: {
    readonly coreSessions: CoreSessions;
    readonly claudeHome: string;
    readonly codexReports: string | undefined;
  },
  coreId: string,
  address: string,
  blocked: {
    readonly message: string | undefined;
    readonly title: string;
    readonly at: number | undefined;
  },
  signal: AbortSignal,
): Promise<ReturnType<typeof runAsked>> {
  try {
    const core = await sources.coreSessions.find(coreId, signal);
    if (!core) return undefined;
    const facts = conversationTerminalFacts(
      await core.terminal(address, signal),
      core.machine !== undefined,
    );
    if (!facts || facts.remoteMachine) return undefined;
    const prompt = await readConversationPrompt(
      facts,
      {
        claudeHome: sources.claudeHome,
        codexReports: sources.codexReports,
        bridges: undefined,
        latestCount: 40,
      },
      {
        message: blocked.message,
        title: blocked.title,
        ...(blocked.at !== undefined && { blockedAt: blocked.at }),
      },
    );
    return prompt && runAsked(prompt);
  } catch {
    return undefined;
  }
}

/** Presses a Run's answer keys one at a time, then types `text` plus Enter when given. */
export async function pressRunKeys(
  coreSessions: CoreSessions,
  input: {
    readonly terminal: BotTerminalRef;
    readonly keys: readonly string[];
    readonly text?: string | undefined;
  },
  signal: AbortSignal,
): Promise<{ readonly sent: boolean; readonly reason?: string | undefined }> {
  try {
    const core = await coreSessions.find(input.terminal.coreId, signal);
    if (!core) return { sent: false, reason: "core_unavailable" };
    for (const [index, key] of input.keys.entries()) {
      if (index > 0) await sleep(RUN_KEY_PAUSE_MS, undefined, { signal });
      await core.input(input.terminal.address, { keys: [key] }, signal);
    }
    if (input.text !== undefined) {
      await sleep(RUN_KEY_PAUSE_MS, undefined, { signal });
      await core.input(input.terminal.address, { text: input.text }, signal);
    }
    return { sent: true };
  } catch {
    return { sent: false, reason: "send_failed" };
  }
}

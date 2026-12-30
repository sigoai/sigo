import { DOMAIN_CODES, isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";

import type { BotConversationViewState } from "../client/conversation-reducer.ts";
import { BotReadOnlyError } from "./bot-actions.ts";
import type { BotMutations } from "./use-bot-mutations.ts";

/** What a Bot has to finish, or get back, before it can start fresh. */
export type FreshStartWait = "answering" | "deciding" | "offline";

export type FreshStartProblem =
  | FreshStartWait
  /** The Host daemon refused: the Bot got busy before this client saw it. */
  | "busy"
  | "outdated"
  /** No reply. It may have worked, and trying again is safe. */
  | "unconfirmed";

/**
 * What a fresh start waits for right now. The Host daemon refuses it while a turn is active or
 * parked. A parked turn is no longer the active one: it shows as an open request.
 */
export function freshStartWait(
  { activeTurn, decisionCards }: Pick<BotConversationViewState, "activeTurn" | "decisionCards">,
  connected: boolean,
): FreshStartWait | null {
  if (!connected) return "offline";
  if (activeTurn) return "answering";
  const parked = decisionCards.some(
    ({ kind, status }) => kind === "guardrail" && status === "pending",
  );
  return parked ? "deciding" : null;
}

export function freshStartFailure(error: unknown): FreshStartProblem {
  if (error instanceof BotReadOnlyError) return "offline";
  if (isDaemonRpcError(error)) {
    if (error.domainCode === DOMAIN_CODES.BOT_TURN_ACTIVE) return "busy";
    if (error.status === StatusCode.UNIMPLEMENTED) return "outdated";
  }
  return "unconfirmed";
}

/** What stops a fresh start, and what to do about it. */
export function freshStartNotice(problem: FreshStartProblem, botName: string): string {
  switch (problem) {
    case "answering":
      return `${botName} is still answering. Wait until it is done, or stop it.`;
    case "deciding":
      return `${botName} is waiting for your decision. Approve or decline its request first.`;
    case "busy":
      return `${botName} is still answering or waiting for your decision. Finish that first, then try again.`;
    case "offline":
      return `The computer that runs ${botName} is not connected. Start fresh when it is back.`;
    case "outdated":
      return `Update Sigo on the computer that runs ${botName} first, then try again.`;
    case "unconfirmed":
      return `The computer that runs ${botName} did not confirm it. Check the connection and try again.`;
  }
}

/** Which conversation the Bot forgets. */
export type FreshStartPlace = "main" | "side" | "outside";

/** The words of the question and its result, the same on every client. */
export function freshStartCopy(
  botName: string,
  place: FreshStartPlace = "main",
): {
  readonly title: string;
  readonly consequence: string;
  readonly done: string;
} {
  if (place === "side") {
    return {
      title: "Start fresh in this conversation?",
      consequence: `${botName} forgets for good what was said here, but you still see the messages, and its other conversations stay as they are.`,
      done: `${botName} starts fresh here with your next message.`,
    };
  }
  if (place === "outside") {
    return {
      title: "Start fresh in this conversation?",
      consequence: `${botName} forgets for good what was said here, but you still see the messages, and nothing changes in the chat app.`,
      done: `${botName} starts fresh with the next message.`,
    };
  }
  return {
    title: `Start fresh with ${botName}?`,
    consequence: `${botName} forgets this conversation for good, but you still see the messages, and its SOUL.md, MEMORY.md, skills and tasks stay as they are.`,
    done: `${botName} starts fresh with your next message.`,
  };
}

export interface FreshStart {
  readonly pending: boolean;
  /** What it waits for, or why the last try did not work. */
  readonly problem: FreshStartProblem | null;
  /** It waits for the Bot or its computer, and is possible again without another press. */
  readonly waiting: boolean;
  /** Forgets the last try, for when the question opens again. */
  readonly reset: () => void;
  readonly start: (onDone: () => void) => void;
}

/**
 * The state behind the question "Start fresh?", the same on every client. `side` is the Side conversation
 * that `view` is about; none is the Main conversation.
 */
export function freshStartOf(
  mutation: BotMutations["startFresh"],
  view: Parameters<typeof freshStartWait>[0],
  connected: boolean,
  side?: string,
): FreshStart {
  const wait = freshStartWait(view, connected);
  return {
    pending: mutation.isPending,
    problem: wait ?? (mutation.isError ? freshStartFailure(mutation.error) : null),
    waiting: wait !== null,
    reset: mutation.reset,
    start(onDone) {
      if (wait === null && !mutation.isPending) mutation.mutate(side, { onSuccess: onDone });
    },
  };
}

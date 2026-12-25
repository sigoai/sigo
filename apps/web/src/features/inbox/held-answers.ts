import type { ChatAnswer } from "@sigo/conversations/client";
import { createStore } from "@sigo/state";
import type { InboxEntry, InboxRequest } from "@sigo/terminals/contract";

/** How long an answer can be taken back before it leaves (rule A12). */
export const UNDO_MS = 5_000;
/** How long a computer may still report the request after its answer arrived. */
export const LEAVING_MS = 10_000;

/** Identity of a request as one comparable string: a new turn or a new blocked state is a new request. */
export function requestKey({ reference, createdAt, turn, blockedAt }: InboxRequest): string {
  return JSON.stringify([
    reference.environmentId,
    reference.coreId,
    reference.terminalId,
    createdAt,
    turn,
    blockedAt,
  ]);
}

/** Inbox's own words for the request, which can be the same for two questions. */
export function saidOf({ message, title }: Pick<InboxEntry, "message" | "title">): string {
  return message ?? title;
}

export interface Answer {
  readonly request: InboxRequest;
  /** The id of the Chat request that was on screen. An agent can ask again within one Inbox request. */
  readonly question: string;
  /** Inbox's own words for the request. */
  readonly said: string;
  readonly answers: readonly ChatAnswer[];
  /** The options' own words. */
  readonly text: string;
  /** Whose question it answers. */
  readonly whose: string;
}

interface HeldAnswersState {
  /** Questions whose card has left: held, being sent, or sent. */
  readonly answered: ReadonlySet<string>;
  /** Questions whose answer may still be lost with this page. */
  readonly unsent: ReadonlySet<string>;
  /** Why the last answer to a question did not get through. */
  readonly problems: ReadonlyMap<string, string>;
  /** Requests that the computer still reports although this browser answered them, with Inbox's words. */
  readonly leaving: ReadonlyMap<string, string>;
}

interface HeldAnswersPort {
  /** Sends it once. Returns what went wrong in words, or nothing. */
  send(answer: Answer): Promise<string | undefined>;
  onHeld(id: string, answer: Answer): void;
  /** From here on it cannot be taken back. */
  onSending(id: string, answer: Answer): void;
  /** It was sent, taken back, or could not be sent. */
  onSettled(id: string, answer: Answer, problem: string | undefined): void;
}

export function answerId(request: InboxRequest, question: string): string {
  return JSON.stringify([requestKey(request), question]);
}

function without(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  return new Set([...ids].filter((other) => other !== id));
}

function replaced(map: ReadonlyMap<string, string>, id: string, value: string | undefined) {
  const next = new Map(map);
  if (value === undefined) next.delete(id);
  else next.set(id, value);
  return next;
}

/**
 * An answer waits here before it is sent, so that it can be taken back. It lives as long as the
 * workbench, not the card: another page may be in front when the time is up. One answer is held at a
 * time; the next one sends it (decision 0173).
 */
export function createHeldAnswers(port: HeldAnswersPort) {
  const store = createStore((): HeldAnswersState => ({
    answered: new Set(),
    unsent: new Set(),
    problems: new Map(),
    leaving: new Map(),
  }));
  let held: { id: string; answer: Answer; timer: ReturnType<typeof setTimeout> } | undefined;

  function change(
    id: string,
    answer: Answer,
    next: { answered: boolean; unsent: boolean; problem?: string },
  ) {
    const { answered, unsent, problems, leaving } = store.getState();
    store.setState({
      answered: next.answered ? new Set([...answered, id]) : without(answered, id),
      unsent: next.unsent ? new Set([...unsent, id]) : without(unsent, id),
      problems: replaced(problems, id, next.problem),
      leaving: replaced(
        leaving,
        requestKey(answer.request),
        next.answered ? answer.said : undefined,
      ),
    });
  }

  async function sendHeld() {
    if (!held) return;
    const { id, answer, timer } = held;
    clearTimeout(timer);
    held = undefined;
    port.onSending(id, answer);
    const problem = await port
      .send(answer)
      .catch(() => "Could not confirm that the answer arrived. Check the terminal.");
    change(id, answer, {
      answered: problem === undefined,
      unsent: false,
      ...(problem && { problem }),
    });
    port.onSettled(id, answer, problem);
    if (problem !== undefined) return;
    setTimeout(() => {
      const { leaving } = store.getState();
      store.setState({ leaving: replaced(leaving, requestKey(answer.request), undefined) });
    }, LEAVING_MS);
  }

  function release(problem?: string): boolean {
    if (!held) return false;
    const { id, answer, timer } = held;
    clearTimeout(timer);
    held = undefined;
    change(id, answer, { answered: false, unsent: false });
    port.onSettled(id, answer, problem);
    return true;
  }

  return {
    store,
    hold(answer: Answer) {
      const id = answerId(answer.request, answer.question);
      if (store.getState().answered.has(id)) return;
      void sendHeld();
      held = { id, answer, timer: setTimeout(() => void sendHeld(), UNDO_MS) };
      change(id, answer, { answered: true, unsent: true });
      port.onHeld(id, answer);
    },
    /** Takes back the held answer: the one named, or whichever it is. False when it has left. */
    undo: (id?: string) => (id === undefined || held?.id === id) && release(),
    /** The workbench closes: what is still held is not sent. */
    close() {
      if (held) release(`Not sent. You left before "${held.answer.text}" was sent.`);
    },
  };
}

export type HeldAnswers = ReturnType<typeof createHeldAnswers>;

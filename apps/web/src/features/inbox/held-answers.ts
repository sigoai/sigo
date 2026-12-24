import { createStore } from "@sigo/state";
import type { InboxRequest, QuickReplyKey } from "@sigo/terminals/contract";

/** How long an answer can be taken back before it leaves (rule A12). */
export const UNDO_MS = 5_000;

export interface Answer {
  readonly request: InboxRequest;
  readonly key: QuickReplyKey;
  /** The option's own words. */
  readonly text: string;
  /** Whose question it answers. */
  readonly whose: string;
}

interface HeldAnswersState {
  /** Requests whose card has left: held, being sent, or sent. */
  readonly answered: ReadonlySet<string>;
  /** Requests whose answer may still be lost with this page. */
  readonly unsent: ReadonlySet<string>;
  /** Why the last answer to a request did not get through. */
  readonly problems: ReadonlyMap<string, string>;
}

interface HeldAnswersPort {
  /** Sends it once. Returns what went wrong in words, or nothing. */
  send(answer: Answer): Promise<string | undefined>;
  onHeld(id: string, answer: Answer): void;
  /** It was sent, taken back, or could not be sent. */
  onSettled(id: string, answer: Answer, problem: string | undefined): void;
}

export function requestId(request: InboxRequest): string {
  const { environmentId, coreId, terminalId } = request.reference;
  return JSON.stringify([
    environmentId,
    coreId,
    terminalId,
    request.createdAt,
    request.turn,
    request.blockedAt,
  ]);
}

function without(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  return new Set([...ids].filter((other) => other !== id));
}

/**
 * Answers wait here before they are sent, so that one can be taken back. They live as long as the
 * workbench, not the card: another page may be in front when the time is up.
 */
export function createHeldAnswers(port: HeldAnswersPort) {
  const store = createStore((): HeldAnswersState => ({
    answered: new Set(),
    unsent: new Set(),
    problems: new Map(),
  }));
  const held = new Map<string, { answer: Answer; timer: ReturnType<typeof setTimeout> }>();

  function change(id: string, next: { answered: boolean; unsent: boolean; problem?: string }) {
    const { answered, unsent, problems } = store.getState();
    const rest = [...problems].filter(([key]) => key !== id);
    store.setState({
      answered: next.answered ? new Set([...answered, id]) : without(answered, id),
      unsent: next.unsent ? new Set([...unsent, id]) : without(unsent, id),
      problems: new Map(next.problem === undefined ? rest : [...rest, [id, next.problem]]),
    });
  }

  async function send(id: string, answer: Answer) {
    held.delete(id);
    const problem = await port
      .send(answer)
      .catch(() => "Could not confirm that the answer arrived. Check the terminal.");
    change(id, { answered: problem === undefined, unsent: false, ...(problem && { problem }) });
    port.onSettled(id, answer, problem);
  }

  function undo(id: string | undefined = [...held.keys()].at(-1)): boolean {
    const item = id === undefined ? undefined : held.get(id);
    if (id === undefined || !item) return false;
    clearTimeout(item.timer);
    held.delete(id);
    change(id, { answered: false, unsent: false });
    port.onSettled(id, item.answer, undefined);
    return true;
  }

  return {
    store,
    hold(answer: Answer) {
      const id = requestId(answer.request);
      if (store.getState().answered.has(id)) return;
      held.set(id, { answer, timer: setTimeout(() => void send(id, answer), UNDO_MS) });
      change(id, { answered: true, unsent: true });
      port.onHeld(id, answer);
    },
    /** Takes back one answer, or the last one. False when there is none. */
    undo,
    /** The workbench closes: what is still held is not sent. */
    close() {
      for (const [id, { answer, timer }] of held) {
        clearTimeout(timer);
        change(id, { answered: false, unsent: false });
        port.onSettled(id, answer, `Not sent. You left before "${answer.text}" was sent.`);
      }
      held.clear();
    },
  };
}

export type HeldAnswers = ReturnType<typeof createHeldAnswers>;

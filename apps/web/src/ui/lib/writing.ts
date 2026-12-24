import type { SyntheticEvent } from "react";

// Whether someone is writing in a Chat thread's message field, so that a request does not take the keyboard from it
// (decision 0186): a key meant for the message would answer the agent.

/** A key within this time belongs to what the user was writing. */
const WRITING_MS = 1_500;

const threads = new WeakMap<Element, { at: number; composing: boolean }>();

function note(event: SyntheticEvent, composing?: boolean): void {
  if (!(event.target instanceof HTMLTextAreaElement)) return;
  const before = threads.get(event.currentTarget)?.composing ?? false;
  threads.set(event.currentTarget, { at: performance.now(), composing: composing ?? before });
}

/** Put these on the thread's root. */
export const writingEvents = {
  onKeyDownCapture: (event: SyntheticEvent) => note(event),
  onInput: (event: SyntheticEvent) => note(event),
  onCompositionStart: (event: SyntheticEvent) => note(event, true),
  onCompositionEnd: (event: SyntheticEvent) => note(event, false),
};

/** The field of the thread has text, is composing, or was typed in within the last moment. */
export function isWriting(thread: Element): boolean {
  if (thread.querySelector("textarea")?.value) return true;
  const last = threads.get(thread);
  return last !== undefined && (last.composing || performance.now() - last.at < WRITING_MS);
}

import { effect, keymap } from "nsh";

/** Keys do nothing on a question until it has been in front this long (decision 0173). */
const KEY_DELAY_MS = 600;
const NUMBER_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

export interface AnswerKeysInput {
  /** Everything the question shows. When it changes, there is something new to read. */
  readonly face: () => string;
  readonly enabled: () => boolean;
  readonly onKey: (key: string) => void;
}

/**
 * Number keys that answer the question in front, while no field has the keyboard. A held key
 * counts once. Returns whether a key counts right now, for the other keys of the same question.
 */
export function bindAnswerKeys(input: AnswerKeysInput): () => boolean {
  let shownAt = 0;
  effect(() => {
    input.face();
    shownAt = Date.now();
  });
  const counts = () => input.enabled() && Date.now() - shownAt >= KEY_DELAY_MS;
  effect(() => {
    if (!input.enabled()) return;
    const unbind = NUMBER_KEYS.map((key) =>
      keymap.bind(
        key,
        () => {
          if (counts()) input.onKey(key);
        },
        { when: "notEditing" },
      ),
    );
    return () => {
      for (const stop of unbind) stop();
    };
  });
  return counts;
}

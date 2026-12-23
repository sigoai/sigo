import { effect, keymap, type ViewRef } from "nsh";

/** Keys do nothing on a question until it has been in front this long (decision 0173). */
const KEY_DELAY_MS = 600;
const NUMBER_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;
const ARROW_STEPS: Readonly<Record<string, number>> = { down: 1, right: 1, up: -1, left: -1 };

export interface AnswerKeysInput {
  /** Everything the question shows. When it changes, there is something new to read. */
  readonly face: () => string;
  readonly enabled: () => boolean;
  readonly onKey: (key: string) => void;
}

/** Binds `keys` to the question in front while no field has the keyboard. A held key counts once. */
function bindKeys(keys: readonly string[], input: AnswerKeysInput): () => boolean {
  let shownAt = 0;
  effect(() => {
    input.face();
    shownAt = Date.now();
  });
  const counts = () => input.enabled() && Date.now() - shownAt >= KEY_DELAY_MS;
  effect(() => {
    if (!input.enabled()) return;
    const unbind = keys.map((key) =>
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

/**
 * Number keys that answer the question in front. Returns whether a key counts right now, for the
 * other keys of the same question.
 */
export function bindAnswerKeys(input: AnswerKeysInput): () => boolean {
  return bindKeys(NUMBER_KEYS, input);
}

/**
 * Arrow keys that move the focus through the options. No option has it before, so a Return typed
 * a moment too late answers nothing (decision 0174).
 */
export function bindOptionArrows(
  input: Omit<AnswerKeysInput, "onKey"> & { readonly options: () => readonly ViewRef[] },
): void {
  let at = -1;
  effect(() => {
    input.face();
    at = -1;
  });
  bindKeys(Object.keys(ARROW_STEPS), {
    face: input.face,
    enabled: input.enabled,
    onKey: (key) => {
      const options = input.options();
      at = Math.max(0, Math.min(at + (ARROW_STEPS[key] ?? 0), options.length - 1));
      options[at]?.focus();
    },
  });
}

import { type Accessor, computed, effect, type InputRef, keymap } from "nsh";

// The agent's own draft of the next message, shown in the empty message field (decision 0127).

export interface SuggestionFieldOptions {
  readonly suggestion: Accessor<string | null>;
  readonly draft: Accessor<string>;
  readonly focused: Accessor<boolean>;
  /** An input method composes in the field: its keys are its own. */
  readonly composing: Accessor<boolean>;
  readonly field: Accessor<InputRef | undefined>;
  readonly onTake: (text: string) => void;
}

/**
 * The suggestion that the message field shows, or null. Tab takes it into the draft, with the
 * caret at its end; while none shows, Tab moves the focus as everywhere.
 */
export function bindSuggestionField(options: SuggestionFieldOptions): Accessor<string | null> {
  const shown = computed(() => (options.draft().length === 0 ? options.suggestion() : null));
  effect(() => {
    const text = shown();
    if (text === null || !options.focused() || options.composing()) return;
    return keymap.bind(
      "tab",
      () => {
        options.onTake(text);
        options.field()?.setSelection(text.length);
      },
      { when: "always", forFocus: true },
    );
  });
  return shown;
}

import { type Accessor, computed, effect, type InputRef, keymap, lifecycle, signal } from "nsh";
import { z } from "zod";

import type { ConversationSnapshotVm } from "./types.ts";

// The agent's own draft of the next message, shown in the empty Chat composer (decision 0127).

const suggestionSchema = z.string().min(1).nullable();

/** Claude Code drafts a message some seconds after a turn, or none at all. */
const READS_MS = [1000, 3000, 6000, 12_000, 24_000, 48_000] as const;

export interface ChatSuggestionOptions {
  /** Whether this Chat is on screen in its window. */
  readonly open: Accessor<boolean>;
  readonly snapshot: Accessor<ConversationSnapshotVm | undefined>;
  /** A message is on its way, or an approval waits: the next message is not up yet. */
  readonly busy: Accessor<boolean>;
  /** The suggestion as JSON, `null` when there is none. */
  readonly read: () => Promise<string>;
}

/**
 * What the agent suggests sending next, or null. Its input is read a few times over about a minute
 * after it comes free, until a suggestion shows. A hidden Chat reads nothing (ADR-0093).
 */
export function createChatSuggestion(options: ChatSuggestionOptions): Accessor<string | null> {
  const free = computed(() => {
    const current = options.snapshot();
    return (
      current?.suggestsNextMessage === true &&
      current.composerState === "ready" &&
      !current.streaming &&
      !options.busy()
    );
  });
  // Rows keep their identity until they change, so this moves only with the conversation.
  const latestRow = computed(() => options.snapshot()?.rows.at(-1));
  const reopens = computed(() => options.snapshot()?.reopenCount ?? 0);
  /** One stretch in which a suggestion holds. A new object each time, so an old one never returns. */
  const turn = computed(() => {
    reopens();
    return free() && latestRow() !== undefined ? {} : null;
  });

  const found = signal<{ readonly turn: object; readonly text: string } | null>(null);
  const suggestion = computed(() => {
    const latest = found();
    return latest !== null && latest.turn === turn() ? latest.text : null;
  });
  const reading = computed(
    () => options.open() && lifecycle() !== "background" && suggestion() === null,
  );

  effect(() => {
    const current = turn();
    if (current === null || !reading()) return;
    let over = false;
    const read = async () => {
      try {
        const parsed = suggestionSchema.safeParse(JSON.parse(await options.read()));
        if (!over && parsed.success && parsed.data !== null) {
          found.set({ turn: current, text: parsed.data });
        }
      } catch {
        // A read that fails is like one that finds nothing: the next one tries again.
      }
    };
    const timers = READS_MS.map((delay) => setTimeout(() => void read(), delay));
    return () => {
      over = true;
      for (const timer of timers) clearTimeout(timer);
    };
  });

  return suggestion;
}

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

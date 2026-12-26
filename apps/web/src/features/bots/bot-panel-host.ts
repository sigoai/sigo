/** What the shell knows about Bot home; `none` while the Bot has no conversation to show. */
export type BotPanelState = "none" | "closed" | "open";

/**
 * The shell around a `BotPage` that shows the panel command itself, such as the Desktop View menu.
 * A browser page has none: it listens for the shortcut on its own.
 */
export interface BotPanelHost {
  /** Calls the listener when the person asks for Bot home. Returns how to stop. */
  onToggle(this: void, listener: () => void): () => void;
  report(this: void, state: BotPanelState): void;
}

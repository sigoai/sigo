// Presentation shape for the chat view: describes only what the UI renders, mapped by callers from conversation records (ADR-0012 data layer) or fixtures.
// Matches the identically named types in Web `apps/web/src/ui/chat-thread.tsx`; will move into the corresponding context contract once the data layer lands.

/** Body span: string is plain text, `{ code }` is inline code (monospace, subtle fill, `accent` text). */
export type ChatSpan = string | { readonly code: string };

/** Tool call row: command (monospace), file read, or thinking (renders only "Thinking (N s)", decision 0030). */
export interface ChatTool {
  readonly id: string;
  readonly kind: "command" | "file" | "thinking";
  readonly label: string;
  /** One-line result summary; omitted for thinking. */
  readonly summary?: string;
  /** Completed: renders a trailing `status-done` dot. */
  readonly done?: boolean;
  /** Raw text shown when expanded; if absent, expanding only flips the chevron. */
  readonly detail?: string;
}

export type ChatEntry =
  /** Divider at a conversation boundary (`/clear`, resume): e.g. "New session - 10:12". */
  | {
      readonly kind: "separator";
      readonly id: string;
      readonly label: string;
      readonly time: string;
    }
  | { readonly kind: "user"; readonly id: string; readonly text: string }
  | { readonly kind: "agent"; readonly id: string; readonly spans: readonly ChatSpan[] }
  | { readonly kind: "tools"; readonly id: string; readonly tools: readonly ChatTool[] }
  /** Checklist of completed items listed by the agent (ticket ID + title). */
  | {
      readonly kind: "checklist";
      readonly id: string;
      readonly title: string;
      readonly items: readonly { readonly id: string; readonly label: string }[];
    };

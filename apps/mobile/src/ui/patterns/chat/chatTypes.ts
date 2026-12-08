// Structural view types for the unified chat UI: describes only the shape the UI renders; domain objects are passed structurally.
// Contains no asset or market semantics; cards are registered and rendered by the host shell by kind.
export type ChatAction =
  | "copy"
  | "reply"
  | "react"
  | "edit"
  | "remove"
  | "report"
  | "report-author"
  | "retry"
  | "discard"
  | "pin"
  | "moderate"
  | "save-skill";

export interface ChatReaction {
  readonly emoji: string;
  readonly count: number;
  readonly mine: boolean;
}

export interface ChatAttachment {
  readonly position: number;
  readonly mime: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly localUri: string | null;
}

export interface ChatReplyRef {
  readonly id: string | null;
  readonly authorId: string;
  readonly excerpt: string | null;
  readonly removed: boolean;
}

export type MentionTarget =
  | { readonly kind: "user"; readonly id: string }
  | { readonly kind: "bot"; readonly id: string }
  | { readonly kind: "all" };

export type Entity =
  | {
      readonly kind: "mention";
      readonly start: number;
      readonly end: number;
      readonly target: MentionTarget;
      readonly self?: boolean;
    }
  | { readonly kind: "link"; readonly start: number; readonly end: number; readonly href: string }
  | {
      readonly kind: "skill";
      readonly start: number;
      readonly end: number;
      readonly skillId: string;
    };

export type RichInline =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "bold"; readonly text: string }
  | { readonly kind: "entity"; readonly text: string; readonly entity: Entity };

export interface RichListItem {
  readonly marker: string | null;
  readonly inlines: readonly RichInline[];
}

export type RichBlock =
  | { readonly kind: "paragraph"; readonly inlines: readonly RichInline[] }
  | { readonly kind: "heading"; readonly inlines: readonly RichInline[] }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly RichListItem[] }
  | {
      readonly kind: "table";
      readonly align: readonly ("none" | "left" | "center" | "right")[];
      readonly header: readonly (readonly RichInline[])[];
      readonly rows: readonly (readonly (readonly RichInline[])[])[];
    };

export type RichText = readonly RichBlock[];

export interface ChatTimeMark {
  readonly messageId: string;
  readonly iso: string;
  readonly withDay: boolean;
}

// -- Message view: sources project wire types into this shape; the UI stays decoupled from context types.
export type ChatAuthorKind = "human" | "bot" | "system";

export interface ChatAuthor {
  readonly kind: ChatAuthorKind;
  readonly id: string;
  /** Role supplied by the source (e.g., owner / moderator); used only as a badge label key, not for permission checks. */
  readonly role?: string;
}

/**
 * Ordered content blocks: text, cards, and attachments may interleave rather than being a single body plus a single card.
 * Card `payload` is interpreted by the source; the renderer draws a placeholder if unhandled.
 */
export type ChatContent =
  | { readonly type: "text"; readonly text: RichText }
  | { readonly type: "card"; readonly kind: string; readonly payload: unknown }
  | { readonly type: "attachments"; readonly items: readonly ChatAttachment[] };

/**
 * Local presentation status: `sending` in flight, `failed` failed to send (retryable),
 * `rejected` rejected by policy (terminal), `streaming` generating in progress, `sent` persisted on server.
 */
export type ChatMessageStatus = "sending" | "failed" | "rejected" | "streaming" | "sent";

export interface ChatMessageView {
  readonly id: string;
  /** Source sequence number; null for unsequenced sources and optimistic messages. */
  readonly seq: number | null;
  readonly author: ChatAuthor;
  readonly content: readonly ChatContent[];
  readonly replyTo: ChatReplyRef | null;
  readonly reactions: readonly ChatReaction[];
  readonly status: ChatMessageStatus;
  readonly edited: boolean;
  /** Removal reason: `author` = retracted by author, `moderator` = removed by moderator; UI shows a tombstone without content or reactions. */
  readonly removed: "author" | "moderator" | null;
  /** Moderation hold: `own` = render own content with an under-review marker; `hidden` = collapse others' content to a placeholder. */
  readonly underReview: "own" | "hidden" | null;
  readonly createdAt: string;
}

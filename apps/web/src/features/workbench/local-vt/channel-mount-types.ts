import type { ToChannel } from "./channel-protocol.ts";

// Upstream items queued by ChannelMount: input bytes or a whole image (sent in chunks), plus query answers
// tracked only for their receipt.

export type ImageMessage = Extract<ToChannel, { t: "image" }>;

/**
 * Upstream content queued behind a take receipt or already sent awaiting receipt: input bytes or a whole image (sent in chunks).
 * `resent`: already put back after rejection; do not retry if rejected again.
 */
export type Sending =
  | {
      readonly kind: "input";
      readonly data: Uint8Array;
      readonly resent?: true;
      readonly trace?: number;
      readonly local?: true;
      readonly guardedId?: number;
    }
  | { readonly kind: "image"; readonly image: ImageMessage; readonly resent?: true };

/** An answer awaiting its receipt (SIGO-353): tracked only so its receipt resolves; never queued, resent, or reported. */
export type Answer = { readonly kind: "answer" };
export type Tracked = Sending | Answer;

/** Drop answers from reclaimed in-flight tokens: they are neither resent nor reported to the user (SIGO-353). */
export function sendings(tokens: Tracked[]): Sending[] {
  return tokens.filter((token): token is Sending => token.kind !== "answer");
}

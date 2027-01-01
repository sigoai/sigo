// What a client needs of messages that wait, wherever they are kept: on the device that wrote them, or on the computer of
// the Bot. Changing, canceling and asking about them is one piece of UI over this (`useWaitingMessages`).
import type { MessageWait } from "./message-delivery.ts";

/** A message that the Bot does not have yet, wherever it is kept: on this device or on the computer of the Bot. */
export interface WaitingMessage {
  /** The ID of its row in the conversation. */
  readonly id: string;
  readonly text: string;
  /** Unset for one that was refused: it waits for its owner. */
  readonly for?: MessageWait;
  /** It could go now, and is so old that its owner is asked first. `waited` is unset when no clock tells. */
  readonly asks?: { readonly waited: number | undefined };
  /** The Bot worked on it before it had to wait, so it can only be canceled. */
  readonly begun?: true;
  /** It came while the Bot worked on an earlier one and was read with it, so it is that one that can be canceled. */
  readonly isRead?: true;
}

/**
 * The messages of one conversation that wait, in their order, and what their owner can do with them. An action answers
 * `false` when it came too late, because the message is on its way or another window changes it.
 */
export interface WaitingMessages {
  readonly list: readonly WaitingMessage[];
  /** Those on the computer of the Bot that were canceled here, until `restore` or `settle`. */
  readonly canceled?: ReadonlySet<string> | undefined;
  /** It is being changed, so neither it nor what was written after it goes until `release`. */
  readonly hold: (id: string) => Promise<boolean>;
  readonly release: (id: string) => void;
  /** Puts other words in its place, and ends a `hold`. It goes as if it had been written now. */
  readonly change: (id: string, text: string) => Promise<boolean>;
  /** Its row says `Canceled` until `restore` or `settle`. */
  readonly cancel: (ids: readonly string[]) => Promise<boolean>;
  readonly restore: (id: string) => Promise<boolean>;
  /** Its owner went on, so what was canceled cannot come back. */
  readonly settle: () => void;
  /** They are still wanted, and go. */
  readonly confirm: (ids: readonly string[]) => Promise<boolean>;
}

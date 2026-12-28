import { BotConversationError, type BotConversationErrorKind } from "../client.ts";

export interface BotConversationFailure {
  readonly kind: BotConversationErrorKind | "connection";
  readonly title: string;
  readonly description: string;
  readonly retryable: boolean;
}

const failures: Record<BotConversationFailure["kind"], Omit<BotConversationFailure, "kind">> = {
  not_found: {
    title: "This Bot was deleted",
    description: "Its conversation was deleted with it.",
    retryable: false,
  },
  unsupported_version: {
    title: "Update Sigo to talk to this Bot",
    description: "This device and the computer of the Bot need the same version. Nothing is lost.",
    retryable: true,
  },
  invalid_response: {
    title: "This conversation did not load",
    description: "Sigo could not read what the computer sent. The Bot may still be working.",
    retryable: true,
  },
  snapshot_unavailable: {
    title: "This conversation is not here yet",
    description: "Its computer is offline, and this device has not opened it before.",
    retryable: true,
  },
  connection: {
    title: "This conversation did not load",
    description: "The computer did not reply. The Bot may still be working.",
    retryable: true,
  },
};

export function botConversationFailure(
  deleted: boolean,
  error: unknown,
): BotConversationFailure | null {
  if (!deleted && error == null) return null;
  const kind = deleted
    ? "not_found"
    : error instanceof BotConversationError
      ? error.kind
      : "connection";
  return { kind, ...failures[kind] };
}

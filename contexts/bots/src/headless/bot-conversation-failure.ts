import { BotConversationError, type BotConversationErrorKind } from "../client.ts";

export interface BotConversationFailure {
  readonly kind: BotConversationErrorKind | "connection";
  readonly title: string;
  readonly description: string;
  readonly retryable: boolean;
}

const failures: Record<BotConversationFailure["kind"], Omit<BotConversationFailure, "kind">> = {
  not_found: {
    title: "Bot is no longer available",
    description: "This Bot could not be found on its Computer.",
    retryable: false,
  },
  unsupported_version: {
    title: "Bot conversation is incompatible",
    description: "Update Sigo on this device and the Computer that hosts this Bot, then try again.",
    retryable: true,
  },
  invalid_response: {
    title: "Could not read the Bot conversation",
    description: "Sigo received conversation data in an unexpected format.",
    retryable: true,
  },
  snapshot_unavailable: {
    title: "Offline conversation unavailable",
    description: "Connect to the Computer that hosts this Bot to load its conversation.",
    retryable: true,
  },
  connection: {
    title: "Could not connect to the Bot",
    description: "Check the connection to the Computer that hosts this Bot and try again.",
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

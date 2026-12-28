import {
  BotConversationError,
  botsProblem,
  type BotConversationErrorKind,
  type BotsProblem,
} from "../client.ts";

export interface BotConversationFailure {
  readonly kind: BotConversationErrorKind | "connection" | "unavailable";
  /** Why the computer answers without its Bots; only with `unavailable`. */
  readonly problem?: BotsProblem | undefined;
  readonly title: string;
  readonly description: string;
  readonly retryable: boolean;
}

const failures: Record<
  BotConversationFailure["kind"],
  Omit<BotConversationFailure, "kind" | "problem">
> = {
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
  unavailable: {
    title: "Bots unavailable",
    description: "Your terminals are not affected.",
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
  if (deleted) return { kind: "not_found", ...failures.not_found };
  if (error instanceof BotConversationError) return { kind: error.kind, ...failures[error.kind] };
  const problem = botsProblem(error);
  if (problem) return { kind: "unavailable", problem, ...failures.unavailable };
  return { kind: "connection", ...failures.connection };
}

import {
  BOT_API_PATHS,
  BOT_CONVERSATION_PROTOCOL_VERSION,
  BOT_CONVERSATION_VERSION_MISMATCH,
  botReadArchivePagePlaintextSchema,
  botReadSnapshotPlaintextSchema,
  type BotReadArchivePagePlaintext,
  type BotReadSnapshotPlaintext,
} from "../contract.ts";

export type BotConversationErrorKind =
  | "unsupported_version"
  | "invalid_response"
  | "not_found"
  | "snapshot_unavailable";

const messages: Record<BotConversationErrorKind, string> = {
  unsupported_version: "Unsupported Bot conversation protocol version.",
  invalid_response: "Invalid Bot conversation response.",
  not_found: "Bot not found.",
  snapshot_unavailable: "Offline Bot conversation unavailable.",
};

export class BotConversationError extends Error {
  override name = "BotConversationError";
  readonly kind: BotConversationErrorKind;

  constructor(kind: BotConversationErrorKind, cause?: unknown) {
    super(messages[kind], { cause });
    this.kind = kind;
  }
}

/** Only a stable rejection from a conversation endpoint can establish that a Bot is missing. */
export function botConversationRejection(
  path: string,
  status: number,
  code: unknown,
): BotConversationError | undefined {
  if (path !== BOT_API_PATHS.get && path !== BOT_API_PATHS.stream) return undefined;
  if (status === 409 && code === BOT_CONVERSATION_VERSION_MISMATCH) {
    return new BotConversationError("unsupported_version");
  }
  if (status === 404 && code === "bot_not_found") return new BotConversationError("not_found");
  return undefined;
}

export function requireBotConversationVersion(
  raw: unknown,
  field: "protocolVersion" | "version",
): void {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new BotConversationError("invalid_response");
  }
  const version = Object.getOwnPropertyDescriptor(raw, field)?.value;
  if (version !== BOT_CONVERSATION_PROTOCOL_VERSION) {
    throw new BotConversationError(
      "unsupported_version",
      typeof version === "number" ? version : undefined,
    );
  }
}

export function parseBotConversationData<T>(schema: { parse(value: unknown): T }, raw: unknown): T {
  try {
    return schema.parse(raw);
  } catch (error) {
    throw new BotConversationError("invalid_response", error);
  }
}

export function parseBotReadSnapshot(raw: unknown): BotReadSnapshotPlaintext {
  requireBotConversationVersion(raw, "version");
  return parseBotConversationData(botReadSnapshotPlaintextSchema, raw);
}

export function parseBotArchivePage(raw: unknown): BotReadArchivePagePlaintext {
  requireBotConversationVersion(raw, "version");
  return parseBotConversationData(botReadArchivePagePlaintextSchema, raw);
}

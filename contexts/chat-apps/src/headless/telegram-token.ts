import { isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";

export const retry = "Check the connection and try again.";

export function tokenProblem(error: unknown): string {
  if (!isDaemonRpcError(error)) return retry;
  switch (error.status) {
    case StatusCode.INVALID_ARGUMENT:
      return "Telegram rejected this token. Paste a new one from BotFather.";
    case StatusCode.FAILED_PRECONDITION:
      return "Check the Bot and its pairing status in Chat apps.";
    case StatusCode.ALREADY_EXISTS:
      return "This computer already has a Telegram account for this Bot. Check Chat apps.";
    case StatusCode.UNAVAILABLE:
      return "Telegram is unavailable. Try again.";
    default:
      return retry;
  }
}

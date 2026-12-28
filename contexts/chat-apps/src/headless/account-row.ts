import type { LarkAccount, TelegramAccount } from "../contract.ts";

/** The state of an account and what to do about it. */
export interface AccountRow {
  status: string;
  connected?: boolean;
  help?: string;
  label?: string;
  action?: () => void;
}

export interface RowPlace {
  readonly botName: string;
  readonly computerName: string;
  /** It has been connecting for a while. */
  readonly slow: boolean;
}

export interface TelegramActions {
  readonly enterToken: () => void;
  readonly pair: () => void;
  readonly activateHere: () => void;
}

/** Where every account of the page is in the same trouble, only the first says what to do. */
export function withoutHelp({ status }: AccountRow): AccountRow {
  return { status };
}

export function telegramRow(
  account: TelegramAccount,
  { botName, computerName, slow }: RowPlace,
  actions: TelegramActions,
): AccountRow {
  const replace = { label: "Enter token", action: actions.enterToken };
  switch (account.status) {
    case "connected":
      return { status: "Connected", connected: true };
    case "connecting":
      return {
        status: "Connecting",
        help: slow
          ? `Still waiting for Telegram. Check the connection on ${computerName}.`
          : `${botName} will reconnect to Telegram automatically.`,
      };
    case "not_paired":
      return {
        status: "Not paired yet",
        help: `Press Start in your private chat with @${account.username}.`,
        label: "Open in Telegram",
        action: actions.pair,
      };
    case "credential_needed":
      return {
        status: "Token needed",
        help: `${botName} moved to ${computerName}. Enter your token here to keep your groups and conversations.`,
        ...replace,
      };
    case "credential_rejected":
      return {
        status: "Token rejected",
        help: "Telegram rejected the token. Get a new one from BotFather.",
        ...replace,
      };
    case "used_elsewhere_webhook":
      return {
        status: "Used elsewhere",
        help: `A webhook receives these messages. Use here removes it and sends new messages to ${botName}.`,
        label: "Use here",
        action: actions.activateHere,
      };
    case "used_elsewhere_polling":
      return {
        status: "Used elsewhere",
        help: `Another program is fetching messages. Stop it and ${botName} will reconnect. Or get a new token from BotFather.`,
        ...replace,
      };
  }
}

const LARK_STATUS: Record<LarkAccount["status"], string> = {
  connected: "Connected",
  connecting: "Connecting",
  not_paired: "Not paired yet",
  credential_needed: "App Secret needed",
  credential_rejected: "App Secret rejected",
};

export function larkRow({ status }: LarkAccount): AccountRow {
  return { status: LARK_STATUS[status], connected: status === "connected" };
}

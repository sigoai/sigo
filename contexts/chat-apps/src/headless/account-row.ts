import type { LarkAccount, TelegramAccount } from "../contract.ts";
import {
  LARK_FILES,
  LARK_READ,
  LARK_WHOLE_GROUP,
  larkPages,
  larkPermissionPage,
} from "../lark-console.ts";
import { nextInLark } from "./lark-setup.ts";

/** The state of an account and what to do about it. */
export interface AccountRow {
  status: string;
  connected?: boolean;
  /** Something is wrong that only the owner can put right. */
  bad?: boolean;
  help?: string;
  label?: string;
  action?: () => void;
  /** Where the label leads, in place of an action. */
  url?: string;
}

/** A permission that the account works without, what is different, and where to allow it. */
export interface PermissionHint {
  readonly text: string;
  readonly label: string;
  readonly url: string;
}

function permissionHint(
  account: LarkAccount,
  permission: string,
  text: string,
): PermissionHint | undefined {
  return account.setup?.missingPermissions?.includes(permission)
    ? { text, label: "Allow in Lark", url: larkPermissionPage(account, permission) }
    : undefined;
}

/** Said under the state of the account, what the owner meets first before the rest. */
export function accountHints(account: LarkAccount, botName: string): readonly PermissionHint[] {
  return [
    permissionHint(
      account,
      LARK_FILES,
      `${botName} does not get the pictures and files you send. To read them, Lark has to allow ${LARK_FILES}.`,
    ),
    permissionHint(
      account,
      LARK_READ,
      `${botName} does not get a message that you quote, and after an interruption it may answer late what you wrote in the meantime. To read both, Lark has to allow ${LARK_READ}.`,
    ),
  ].filter((hint) => hint !== undefined);
}

/** Said above the groups. */
export function mentionHint(account: LarkAccount, botName: string): PermissionHint | undefined {
  return permissionHint(
    account,
    LARK_WHOLE_GROUP,
    `Every message to ${botName} needs a mention, also in a thread it is in. To go on there without one, Lark has to allow ${LARK_WHOLE_GROUP}.`,
  );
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
        bad: true,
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

export interface LarkActions {
  readonly enterSecret: () => void;
  readonly finish: () => void;
  readonly pair: () => void;
}

export function larkRow(
  account: LarkAccount,
  { botName, computerName, slow }: RowPlace,
  actions: LarkActions,
): AccountRow {
  const replace = { label: "Enter App Secret", action: actions.enterSecret };
  const pages = larkPages(account);
  const version = account.setup?.version;
  switch (account.status) {
    case "connected":
      return { status: "Connected", connected: true };
    case "connecting":
      return {
        status: "Connecting",
        help: slow
          ? `Still waiting for Lark. Check the connection on ${computerName}.`
          : `${botName} will reconnect to Lark automatically.`,
      };
    case "setup_unfinished":
      return {
        status: "Not finished",
        help: nextInLark(account.setup),
        label: "Continue setup",
        action: actions.finish,
      };
    case "waiting_for_approval":
      return {
        status: "Waiting for approval",
        help: `Your Lark administrator has to approve ${version && "name" in version ? `version ${version.name}` : "the version"}. After that you pair with a code.`,
        label: "Show in Lark",
        url: pages.versions,
      };
    case "not_paired":
      return {
        status: "Not paired yet",
        help: `Send ${botName} the code in Lark. Until then it answers nobody.`,
        label: "Show code",
        action: actions.pair,
      };
    case "credential_needed":
      return {
        status: "App Secret needed",
        help: `${botName} moved to ${computerName}. Enter the App Secret here to keep your groups and conversations.`,
        ...replace,
      };
    case "credential_rejected":
      return {
        status: "App Secret rejected",
        bad: true,
        help: "Lark refused it. If it was reset, copy the new one from Credentials & Basic Info.",
        ...replace,
      };
    case "turned_off":
      return {
        status: "Turned off in Lark",
        bad: true,
        help: "An administrator turned this app off or removed it. Your pairing and groups are kept. Ask to have it turned on again.",
        label: "Show in Lark",
        url: pages.app,
      };
  }
}

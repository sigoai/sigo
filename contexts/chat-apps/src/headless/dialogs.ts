import type { AllowedGroup, ChatAccount, PairingLink, TelegramAccount } from "../contract.ts";
import { accountHandle, CHAT_APPS } from "./apps.ts";
import type { GroupRow } from "./group-rows.ts";
import { retry } from "./telegram-token.ts";

export type Step =
  | { name: "group"; account: ChatAccount; group: GroupRow; access: AllowedGroup["access"] }
  | { name: "removeGroup"; account: ChatAccount; group: GroupRow }
  | { name: "choose" }
  | { name: "token"; account?: TelegramAccount | undefined }
  | { name: "pair"; account: TelegramAccount; link: PairingLink }
  | { name: "remove"; account: ChatAccount }
  | { name: "useHere"; account: TelegramAccount };

export interface Dialog {
  title: string;
  lead: string;
  label: string;
  disabled?: boolean;
  destructive?: boolean;
  confirm?: () => void;
  url?: string;
  choices?: { name: string; detail: string; checked: boolean; choose: () => void }[];
  removeGroup?: () => void;
  field?: {
    token: string;
    edit: (value: string) => void;
    help: string;
    disclosure: string[];
  };
}

export interface DialogState {
  readonly botName: string;
  readonly computerName: string;
  readonly offline: boolean;
  readonly busy: boolean;
  /** The accounts could not be read again. */
  readonly unread: boolean;
  readonly problem: string | undefined;
  readonly token: string;
  readonly expired: boolean;
  readonly waiting: boolean;
}

export interface DialogActions {
  readonly tryAgain: () => void;
  readonly readAgain: () => void;
  readonly go: (step: Step) => void;
  readonly editToken: (value: string) => void;
  readonly checkToken: () => void;
  readonly pair: (account: TelegramAccount) => void;
  readonly waitForStart: () => void;
  readonly activateHere: (account: TelegramAccount) => void;
  readonly changeGroup: (
    account: ChatAccount,
    group: AllowedGroup,
    access: AllowedGroup["access"] | "remove",
  ) => void;
  readonly remove: (account: ChatAccount) => void;
}

export function dialogFor(step: Step, state: DialogState, actions: DialogActions): Dialog {
  const { botName, computerName, offline, busy } = state;
  const reconnect = {
    title: "Computer offline",
    lead: `Wake ${computerName} or turn it on, then try again.`,
    label: "Try again",
    confirm: actions.tryAgain,
  };
  if (offline && step.name !== "token") return reconnect;
  if ((step.name === "group" || step.name === "removeGroup") && state.unread)
    return {
      title: "Could not read Chat apps",
      lead: retry,
      label: "Try again",
      confirm: actions.readAgain,
    };
  switch (step.name) {
    case "group":
      return groupDialog(step, state, actions);
    case "removeGroup":
      return {
        title: `Remove ${step.group.label}?`,
        lead: `${botName} stops answering this group immediately. You can still read its conversations in Bot home.`,
        label: "Remove group",
        destructive: true,
        confirm: () => actions.changeGroup(step.account, step.group, "remove"),
      };
    case "choose":
      return {
        title: "Add chat app",
        lead: `Where do you want to talk to ${botName}?`,
        label: "Telegram",
        confirm: () => actions.go({ name: "token" }),
      };
    case "token":
      return { ...tokenDialog(step.account, state, actions), ...(offline && reconnect) };
    case "remove": {
      const app = CHAT_APPS[step.account.app];
      const as = step.account.app === "lark" ? "as " : "";
      return {
        title: `Remove ${app.label}?`,
        lead: `${botName} stops answering ${as}${accountHandle(step.account)} immediately. Outside conversations end. You can still read them in Bot home, and ${app.keeps}`,
        label: "Remove",
        destructive: true,
        confirm: () => actions.remove(step.account),
      };
    }
    case "useHere":
      return {
        title: "Use Telegram here?",
        lead: `This removes the webhook for ${accountHandle(step.account)}. The other app will stop receiving messages.`,
        label: "Use here",
        destructive: true,
        disabled: busy,
        confirm: () => actions.activateHere(step.account),
      };
    case "pair":
      return pairDialog(step, state, actions);
  }
}

function groupDialog(
  step: Extract<Step, { name: "group" }>,
  { botName, busy }: DialogState,
  actions: DialogActions,
): Dialog {
  return {
    title: `Access for ${step.group.label}`,
    lead: `Everyone in the group sees what ${botName} shares. Only you can start a proposed Task in Sigo.`,
    label: step.access === "read" ? "Allow reads" : "Answer only",
    disabled: busy || step.group.access === step.access,
    choices: [
      {
        name: "Answer only",
        detail: `${botName} answers from the messages addressed to it.`,
        checked: step.access === "answer_only",
        choose: () => actions.go({ ...step, access: "answer_only" }),
      },
      {
        name: "Can read",
        detail: `${botName} can use all its read permissions for the group. Its memory stays private.`,
        checked: step.access === "read",
        choose: () => actions.go({ ...step, access: "read" }),
      },
    ],
    confirm: () => actions.changeGroup(step.account, step.group, step.access),
    removeGroup: () =>
      actions.go({ name: "removeGroup", account: step.account, group: step.group }),
  };
}

function tokenDialog(
  account: TelegramAccount | undefined,
  { botName, computerName, offline, busy, problem, token }: DialogState,
  actions: DialogActions,
): Dialog {
  let lead = "Open BotFather in Telegram. Send /newbot and follow the steps to get a token.";
  if (busy) lead = `Telegram is checking the token for ${botName}.`;
  else if (account) lead = `Get a new token for ${accountHandle(account)} from BotFather.`;
  return {
    title: account ? "Enter token" : "Connect Telegram",
    lead,
    label: busy ? "Checking..." : "Check token",
    disabled: busy || (!offline && !token.trim()),
    confirm: actions.checkToken,
    field: {
      token,
      edit: actions.editToken,
      help: problem ?? "Paste the token for your Telegram bot.",
      disclosure: [
        `The token stays on ${computerName}.`,
        "For group mentions, turn off privacy mode in BotFather. Telegram then sends every group message to this computer. Sigo discards messages that do not address the Bot.",
        "Telegram keeps your messages, even after you remove it from Sigo. They are not end-to-end encrypted.",
        `Anyone with your Telegram account can speak to ${botName} as you, read what ${botName} can read and start work in a new Worktree.`,
      ],
    },
  };
}

function pairDialog(
  { account, link }: Extract<Step, { name: "pair" }>,
  { botName, expired, waiting }: DialogState,
  actions: DialogActions,
): Dialog {
  const username = accountHandle(account);
  if (expired)
    return {
      title: "Pairing link expired",
      lead: `Get a new link and press Start in your private chat with ${username}.`,
      label: "Get a new link",
      confirm: () => actions.pair(account),
    };
  return {
    title: waiting ? "Waiting for Telegram" : `Pair with ${account.name}`,
    lead: waiting
      ? `Press Start in your private chat with ${username}. Sigo will go on by itself.`
      : `Press Start in your private chat with ${username} to pair Telegram with ${botName}.`,
    label: "Open in Telegram",
    url: link.url,
    confirm: actions.waitForStart,
  };
}

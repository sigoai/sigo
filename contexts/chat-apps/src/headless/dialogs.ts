import type {
  AllowedGroup,
  ChatAccount,
  ChatApp,
  LarkAccount,
  PairingLink,
  TelegramAccount,
} from "../contract.ts";
import { accountHandle, CHAT_APPS } from "./apps.ts";
import type { GroupRow } from "./group-rows.ts";
import type { LarkConnectProblem, LarkStep } from "./lark-setup.ts";
import { retry } from "./telegram-token.ts";

export type Step =
  | { name: "group"; account: ChatAccount; group: GroupRow; access: AllowedGroup["access"] }
  | { name: "removeGroup"; account: ChatAccount; group: GroupRow }
  | { name: "choose" }
  | { name: "token"; account?: TelegramAccount | undefined }
  | { name: "pair"; account: TelegramAccount; link: PairingLink }
  | { name: "remove"; account: ChatAccount }
  | { name: "useHere"; account: TelegramAccount }
  | { name: "larkSecret"; account: LarkAccount };

/** Every step that this module draws. The setup of Lark has a dialog of its own. */
export type AnyStep = Step | LarkStep;

export interface Dialog {
  title: string;
  lead: string;
  /** Without one the dialog has choices that lead on by themselves. */
  label?: string;
  disabled?: boolean;
  destructive?: boolean;
  confirm?: () => void;
  url?: string;
  choices?: { name: string; detail: string; checked: boolean; choose: () => void }[];
  apps?: { app: ChatApp; name: string; detail: string; choose: () => void }[];
  removeGroup?: () => void;
  field?: {
    label: string;
    placeholder: string;
    guide?: { label: string; url: string };
    value: string;
    edit: (value: string) => void;
    bad: boolean;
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
  readonly secret: { readonly value: string; readonly problem: LarkConnectProblem | undefined };
  readonly expired: boolean;
  readonly waiting: boolean;
}

export interface DialogActions {
  readonly tryAgain: () => void;
  readonly readAgain: () => void;
  readonly go: (step: AnyStep) => void;
  readonly editToken: (value: string) => void;
  readonly checkToken: () => void;
  readonly editSecret: (value: string) => void;
  readonly checkSecret: (account: LarkAccount) => void;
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

export function dialogFor(
  step: AnyStep,
  state: DialogState,
  actions: DialogActions,
): Dialog | undefined {
  const { botName, computerName, offline, busy } = state;
  const reconnect = {
    title: "Computer offline",
    lead: `Wake ${computerName} or turn it on, then try again.`,
    label: "Try again",
    confirm: actions.tryAgain,
  };
  if (offline && step.name !== "token" && step.name !== "larkSecret") return reconnect;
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
        apps: [
          {
            app: "telegram",
            name: CHAT_APPS.telegram.label,
            detail: CHAT_APPS.telegram.asks,
            choose: () => actions.go({ name: "token" }),
          },
          {
            app: "lark",
            name: CHAT_APPS.lark.label,
            detail: CHAT_APPS.lark.asks,
            choose: () => actions.go({ name: "larkConnect" }),
          },
        ],
      };
    case "token":
      return { ...tokenDialog(step.account, state, actions), ...(offline && reconnect) };
    case "larkSecret":
      return { ...secretDialog(step.account, state, actions), ...(offline && reconnect) };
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
    case "larkConnect":
    case "larkFinish":
    case "larkPair":
      return undefined;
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
      label: "Bot token",
      placeholder: "Paste the token",
      guide: { label: "Open BotFather", url: "https://t.me/BotFather" },
      value: token,
      edit: actions.editToken,
      bad: problem !== undefined,
      help: problem ?? "Paste the token for your Telegram bot.",
      disclosure: [
        `The token stays on ${computerName}.`,
        `For group mentions, turn off privacy mode in BotFather. Telegram then sends every group message to this computer. Sigo discards what is neither for ${botName} nor in its topics.`,
        `For a conversation per topic, turn on topics in private chats in BotFather. Each topic of your chat with ${botName} is then a conversation of its own.`,
        "Telegram keeps your messages, even after you remove it from Sigo. They are not end-to-end encrypted.",
        `Anyone with your Telegram account can speak to ${botName} as you, read what ${botName} can read and start work in a new Worktree.`,
      ],
    },
  };
}

function secretDialog(
  account: LarkAccount,
  { computerName, busy, secret }: DialogState,
  actions: DialogActions,
): Dialog {
  // Lark does not say when the App Secret belongs to another app.
  const problem =
    secret.problem?.kind === "refused"
      ? `Lark refused it. Copy the App Secret of ${account.name}, not of another app.`
      : secret.problem?.text;
  return {
    title: "Enter App Secret",
    lead: `It is in Credentials & Basic Info of the app ${account.name} in Lark.`,
    label: busy ? "Connecting..." : "Connect",
    disabled: busy || !secret.value.trim(),
    confirm: () => actions.checkSecret(account),
    field: {
      label: "App Secret",
      placeholder: "Paste the App Secret",
      value: secret.value,
      edit: actions.editSecret,
      bad: problem !== undefined,
      help:
        problem ??
        `It stays on ${computerName}.${account.status === "credential_needed" ? " You stay paired." : ""}`,
      disclosure: [],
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

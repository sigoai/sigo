import { isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { useEffect, useState } from "react";

import type { AllowedGroup, ChatAccount, PairingLink } from "../contract.ts";
import type { BotChatAccounts } from "./index.ts";

interface Place {
  readonly botName: string;
  readonly computerName: string;
  readonly offline: boolean;
  readonly onTryAgain: () => void;
}

type Step =
  | { name: "group"; account: ChatAccount; group: AllowedGroup; access: AllowedGroup["access"] }
  | { name: "removeGroup"; account: ChatAccount; group: AllowedGroup }
  | { name: "choose" }
  | { name: "token"; account?: ChatAccount | undefined }
  | { name: "pair"; account: ChatAccount; link: PairingLink }
  | { name: "remove"; account: ChatAccount }
  | { name: "useHere"; account: ChatAccount };

interface Dialog {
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

const retry = "Check the connection and try again.";

function tokenProblem(error: unknown) {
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

interface AccountRow {
  status: string;
  connected?: boolean;
  help?: string;
  label?: string;
  action?: () => void;
}

export interface TelegramSetup {
  account: ChatAccount | undefined;
  row: AccountRow;
  notice: string | undefined;
  dialog: Dialog | undefined;
  close: () => void;
  add: (() => void) | undefined;
  remove: (() => void) | undefined;
  editGroup: (group: AllowedGroup) => void;
  busy: boolean;
  problem: string | undefined;
  offline: boolean;
}

/** A token and a one-time link live only in this open setup flow. */
export function useTelegramSetup(api: BotChatAccounts, place: Place): TelegramSetup {
  const { botName, computerName, offline, onTryAgain } = place;
  const account = api.accounts.data?.[0];
  const [step, setStep] = useState<Step>();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [expired, setExpired] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [slow, setSlow] = useState(false);
  const link = step?.name === "pair" ? step.link : undefined;
  useEffect(() => {
    if (!link) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, link.expiresAtMs - Date.now()));
    return () => clearTimeout(timer);
  }, [link]);
  useEffect(() => {
    if (account?.status !== "connecting") return;
    const timer = setTimeout(() => setSlow(true), 30_000);
    return () => clearTimeout(timer);
  }, [account?.status]);

  function close() {
    setStep(undefined);
    setToken("");
    setProblem(undefined);
  }

  function start(next: Step) {
    setProblem(undefined);
    setNotice(undefined);
    setStep(next);
  }

  async function pair(target: ChatAccount) {
    if (offline || busy) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const link = await api.pairingLink(target.id);
      setExpired(link.expiresAtMs <= Date.now());
      setWaiting(false);
      setStep({ name: "pair", account: target, link });
    } catch {
      setProblem("Could not get a pairing link. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function checkToken() {
    if (busy || offline || !token.trim()) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const saved = await api.submitToken(token.trim());
      close();
      if (saved.status === "not_paired") await pair(saved);
    } catch (error) {
      setProblem(tokenProblem(error));
    } finally {
      setBusy(false);
    }
  }

  async function activateHere(target: ChatAccount) {
    if (busy || offline) return;
    setBusy(true);
    setProblem(undefined);
    try {
      await api.activateHere(target.id);
      close();
    } catch {
      setProblem("Could not use Telegram here. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function changeGroup(
    target: ChatAccount,
    group: AllowedGroup,
    access: AllowedGroup["access"] | "remove",
  ) {
    if (offline || busy) return;
    setBusy(true);
    setProblem(undefined);
    try {
      await api.updateGroup(target.id, group.id, access);
      close();
    } catch {
      setProblem("Check the group's current access and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(target: ChatAccount) {
    if (busy || offline) return;
    setBusy(true);
    setProblem(undefined);
    try {
      await api.remove(target.id);
      close();
      setNotice(
        `${botName} no longer answers on Telegram. You can still read the conversations in Bot home.`,
      );
    } catch {
      setProblem("Could not remove Telegram. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (step?.name === "pair" && account?.id === step.account.id && account.status !== "not_paired") {
    close();
    if (account.status === "connected") setNotice(`Paired. Send ${botName} a message in Telegram.`);
  }
  if (slow && account?.status !== "connecting") setSlow(false);
  if (
    (step?.name === "group" || step?.name === "removeGroup") &&
    !busy &&
    !offline &&
    !api.accounts.isError
  ) {
    const current = account?.groups.find((group) => group.id === step.group.id);
    if (!current || current.name !== step.group.name || current.access !== step.group.access) {
      close();
      setNotice(
        current
          ? "Group settings changed. Check the current access."
          : "This group is no longer allowed.",
      );
    }
  }

  const wake = `Wake ${computerName} or turn it on, then try again.`;
  const row = ((): AccountRow => {
    if (offline)
      return { status: "Computer offline", help: wake, label: "Try again", action: onTryAgain };
    if (api.accounts.isError)
      return {
        status: "Could not read Chat apps",
        help: retry,
        label: "Try again",
        action: () => void api.accounts.refetch(),
      };
    if (!account) return { status: api.accounts.data ? "No chat apps yet" : "Checking..." };
    const replace = { label: "Enter token", action: () => start({ name: "token", account }) };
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
          action: () => void pair(account),
        };
      case "token_needed":
        return {
          status: "Token needed",
          help: `${botName} moved to ${computerName}. Enter your token here to keep your groups and conversations.`,
          ...replace,
        };
      case "token_rejected":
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
          action: () => start({ name: "useHere", account }),
        };
      case "used_elsewhere_polling":
        return {
          status: "Used elsewhere",
          help: `Another program is fetching messages. Stop it and ${botName} will reconnect. Or get a new token from BotFather.`,
          ...replace,
        };
    }
  })();

  const dialog = ((): Dialog | undefined => {
    if (!step) return;
    const reconnect = {
      title: "Computer offline",
      lead: wake,
      label: "Try again",
      confirm: onTryAgain,
    };
    if (offline && step.name !== "token") return reconnect;
    if (step.name === "group") {
      return {
        title: `Access for ${step.group.name}`,
        lead: `Everyone in the group sees what ${botName} shares. Only you can start a proposed Task in Sigo.`,
        label: step.access === "read" ? "Allow reads" : "Answer only",
        disabled: busy || step.group.access === step.access,
        choices: [
          {
            name: "Answer only",
            detail: `${botName} answers from the messages addressed to it.`,
            checked: step.access === "answer_only",
            choose: () => setStep({ ...step, access: "answer_only" }),
          },
          {
            name: "Can read",
            detail: `${botName} can use all its read permissions for the group. Its memory stays private.`,
            checked: step.access === "read",
            choose: () => setStep({ ...step, access: "read" }),
          },
        ],
        confirm: () => void changeGroup(step.account, step.group, step.access),
        removeGroup: () => start({ name: "removeGroup", account: step.account, group: step.group }),
      };
    }
    if (step.name === "removeGroup") {
      return {
        title: `Remove ${step.group.name}?`,
        lead: `${botName} stops answering this group immediately. You can still read its conversations in Bot home.`,
        label: "Remove group",
        destructive: true,
        confirm: () => void changeGroup(step.account, step.group, "remove"),
      };
    }
    if (step.name === "choose") {
      return {
        title: "Add chat app",
        lead: `Where do you want to talk to ${botName}?`,
        label: "Telegram",
        confirm: () => setStep({ name: "token" }),
      };
    }
    if (step.name === "token") {
      return {
        title: step.account ? "Enter token" : "Connect Telegram",
        lead: busy
          ? `Telegram is checking the token for ${botName}.`
          : step.account
            ? `Get a new token for @${step.account.username} from BotFather.`
            : "Open BotFather in Telegram. Send /newbot and follow the steps to get a token.",
        label: busy ? "Checking..." : "Check token",
        disabled: busy || (!offline && !token.trim()),
        confirm: () => void checkToken(),
        ...(offline && reconnect),
        field: {
          token,
          edit: (value: string) => {
            setProblem(undefined);
            setToken(value);
          },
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
    const username = `@${step.account.username}`;
    if (step.name === "remove")
      return {
        title: "Remove Telegram?",
        lead: `${botName} stops answering ${username} immediately. Outside conversations end. You can still read them in Bot home, and Telegram keeps your messages.`,
        label: "Remove",
        destructive: true,
        confirm: () => void remove(step.account),
      };
    if (step.name === "useHere")
      return {
        title: "Use Telegram here?",
        lead: `This removes the webhook for ${username}. The other app will stop receiving messages.`,
        label: "Use here",
        destructive: true,
        disabled: busy,
        confirm: () => void activateHere(step.account),
      };
    if (expired)
      return {
        title: "Pairing link expired",
        lead: `Get a new link and press Start in your private chat with ${username}.`,
        label: "Get a new link",
        confirm: () => void pair(step.account),
      };
    return {
      title: waiting ? "Waiting for Telegram" : `Pair with ${step.account.name}`,
      lead: waiting
        ? `Press Start in your private chat with ${username}. Sigo will go on by itself.`
        : `Press Start in your private chat with ${username} to pair Telegram with ${botName}.`,
      label: "Open in Telegram",
      url: step.link.url,
      confirm: () => setWaiting(true),
    };
  })();

  return {
    account,
    row,
    notice,
    dialog,
    close,
    add:
      !offline && !account && api.accounts.data && !api.accounts.isError
        ? () => start({ name: "choose" })
        : undefined,
    remove: account && !api.accounts.isError ? () => start({ name: "remove", account }) : undefined,
    editGroup: (group) => {
      if (account && !offline && !busy && !api.accounts.isError)
        start({ name: "group", account, group, access: group.access });
    },
    busy,
    problem,
    offline,
  };
}

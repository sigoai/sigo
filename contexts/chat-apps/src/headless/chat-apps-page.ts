import { useEffect, useState } from "react";

import type {
  AllowedGroup,
  ChatAccount,
  ChatApp,
  LarkAccount,
  PairingLink,
  TelegramAccount,
} from "../contract.ts";
import {
  larkRow,
  mentionHint,
  telegramRow,
  withoutHelp,
  type AccountRow,
  type PermissionHint,
} from "./account-row.ts";
import { accountHandle, CHAT_APPS } from "./apps.ts";
import { dialogFor, type AnyStep, type Dialog } from "./dialogs.ts";
import { groupRows, type GroupRow } from "./group-rows.ts";
import type { BotChatAccounts } from "./index.ts";
import { larkSetupView, type LarkSetupView } from "./lark-setup.ts";
import { retry, tokenProblem } from "./telegram-token.ts";
import {
  isInLarkSetup,
  lacksLarkPermission,
  useLarkCredential,
  useLarkPairing,
  useLarkSetupCheck,
} from "./use-lark-setup.ts";

const SLOW_MS = 30_000;

interface Place {
  readonly botName: string;
  readonly computerName: string;
  readonly offline: boolean;
  readonly onTryAgain: () => void;
}

/** One account with everything that belongs to it, down to what ends it. */
export interface AccountBlock {
  readonly id: string;
  readonly app: ChatApp;
  readonly label: string;
  readonly handle: string;
  readonly row: AccountRow;
  readonly notice: string | undefined;
  /** What is different in all of its groups. */
  readonly groupsHint: PermissionHint | undefined;
  readonly groups: readonly GroupRow[];
  readonly editGroup: ((group: GroupRow) => void) | undefined;
  readonly remove: { readonly label: string; readonly start: (() => void) | undefined };
}

export interface ChatAppsPageState {
  readonly accounts: readonly AccountBlock[];
  /** Said in place of the accounts while there are none to show. */
  readonly empty: AccountRow | undefined;
  /** What can still be added: any app, or the one that is missing by its name. */
  readonly add: { readonly label: string; readonly start: () => void } | undefined;
  readonly notice: string | undefined;
  readonly dialog: Dialog | undefined;
  /** The setup of Lark, in place of a dialog. */
  readonly setup: LarkSetupView | undefined;
  readonly close: () => void;
  readonly busy: boolean;
  readonly problem: string | undefined;
  readonly offline: boolean;
}

interface Notice {
  readonly text: string;
  /** Without an account it is about the page. */
  readonly account?: string;
}

/** Accounts that have been connecting for so long that the connection may be at fault. */
function useSlow(accounts: readonly ChatAccount[]): readonly string[] {
  const connecting = accounts
    .filter((account) => account.status === "connecting")
    .map((account) => account.id);
  const key = connecting.join(" ");
  const [slow, setSlow] = useState<readonly string[]>([]);
  useEffect(() => {
    if (!key) return;
    const timer = setTimeout(() => setSlow(key.split(" ")), SLOW_MS);
    return () => clearTimeout(timer);
  }, [key]);
  const still = slow.filter((id) => connecting.includes(id));
  if (still.length !== slow.length) setSlow(still);
  return still;
}

function useExpiry(link: PairingLink | undefined): [boolean, (expired: boolean) => void] {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!link) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, link.expiresAtMs - Date.now()));
    return () => clearTimeout(timer);
  }, [link]);
  return [expired, setExpired];
}

/** A token and a one-time link live only in this open setup flow. */
export function useChatAppsPage(api: BotChatAccounts, place: Place): ChatAppsPageState {
  const { botName, computerName, offline, onTryAgain } = place;
  const { data, isError } = api.accounts;
  const accounts = data ?? [];
  const [step, setStep] = useState<AnyStep>();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [notice, setNotice] = useState<Notice>();
  const [waiting, setWaiting] = useState(false);
  const [expired, setExpired] = useExpiry(step?.name === "pair" ? step.link : undefined);
  const slow = useSlow(accounts);
  const lark = useLarkCredential(api, place);
  const inSetup = accounts.find(isInLarkSetup);
  const pairing = useLarkPairing(
    api,
    step?.name === "larkPair" ? step.account.id : undefined,
    offline,
  );
  const toCheck = inSetup ?? accounts.find(lacksLarkPermission);
  useLarkSetupCheck(api, offline ? undefined : toCheck?.id, step?.name === "larkFinish");

  function close() {
    setStep(undefined);
    setToken("");
    lark.clear();
    setProblem(undefined);
  }

  function start(next: AnyStep) {
    setProblem(undefined);
    setNotice(undefined);
    setStep(next);
  }

  /** One write at a time, and none without the computer. */
  async function attempt(work: () => Promise<void>, failed: (error: unknown) => void) {
    if (busy || offline) return;
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      failed(error);
    } finally {
      setBusy(false);
    }
  }

  async function openPairing(target: TelegramAccount) {
    try {
      const link = await api.pairingLink(target.id);
      setExpired(link.expiresAtMs <= Date.now());
      setWaiting(false);
      setStep({ name: "pair", account: target, link });
    } catch {
      setProblem("Could not get a pairing link. Check the connection and try again.");
    }
  }

  const pair = (target: TelegramAccount) =>
    attempt(
      () => openPairing(target),
      () => undefined,
    );

  const checkToken = () =>
    token.trim()
      ? attempt(
          async () => {
            const saved = await api.connect({ app: "telegram", token: token.trim() });
            close();
            if (saved.app === "telegram" && saved.status === "not_paired") await openPairing(saved);
          },
          (error) => setProblem(tokenProblem(error)),
        )
      : undefined;

  const connectLark = (known?: LarkAccount) =>
    attempt(
      async () => {
        const saved = await lark.submit(known);
        if (!saved) return;
        close();
        if (!known && isInLarkSetup(saved)) setStep({ name: "larkFinish", account: saved });
      },
      () => undefined,
    );

  const activateHere = (target: TelegramAccount) =>
    attempt(
      async () => {
        await api.activateHere(target.id);
        close();
      },
      () => setProblem("Could not use Telegram here. Check the connection and try again."),
    );

  const changeGroup = (
    target: ChatAccount,
    group: AllowedGroup,
    access: AllowedGroup["access"] | "remove",
  ) =>
    attempt(
      async () => {
        await api.updateGroup(target.id, group.id, access);
        close();
      },
      () => {
        close();
        setNotice({
          account: target.id,
          text: "Check the group's current access and try again.",
        });
      },
    );

  const remove = (target: ChatAccount) =>
    attempt(
      async () => {
        await api.remove(target.id);
        close();
        setNotice({
          text: `${botName} ${CHAT_APPS[target.app].removed}. You can still read the conversations in Bot home.`,
        });
      },
      () =>
        setProblem(
          `Could not remove ${CHAT_APPS[target.app].label}. Check the connection and try again.`,
        ),
    );

  const current =
    step && "account" in step ? accounts.find(({ id }) => id === step.account?.id) : undefined;
  if (step?.name === "pair" && current && current.status !== "not_paired") {
    close();
    if (current.status === "connected")
      setNotice({
        account: current.id,
        text: `Paired. Send ${botName} a message in Telegram.`,
      });
  }
  if (step?.name === "larkFinish" || step?.name === "larkPair") {
    if (current?.status === "connected") {
      close();
      setNotice({
        account: current.id,
        text: `Paired. Send ${botName} a message in Lark. To use it in a group, add it there.`,
      });
      // The row of the account says what is wrong now, and what to do about it.
    } else if (data && !(current && (isInLarkSetup(current) || current.status === "connecting")))
      close();
  }
  if ((step?.name === "group" || step?.name === "removeGroup") && !busy && !offline && !isError) {
    const group = groupRows(current ? current.groups : []).find(({ id }) => id === step.group.id);
    if (!group || group.label !== step.group.label || group.access !== step.group.access) {
      close();
      setNotice({
        account: step.account.id,
        text: group
          ? "Group settings changed. Check the current access."
          : "This group is no longer allowed.",
      });
    }
  }

  const trouble = ((): AccountRow | undefined => {
    if (offline)
      return {
        status: "Computer offline",
        help: `Wake ${computerName} or turn it on, then try again.`,
        label: "Try again",
        action: onTryAgain,
      };
    const readAgain = { label: "Try again", action: () => void api.accounts.refetch() };
    if (data === null)
      return {
        status: "Could not confirm the change",
        help: "Group access is unknown. Try again to check the current access.",
        ...readAgain,
      };
    if (isError) return { status: "Could not read Chat apps", help: retry, ...readAgain };
    return undefined;
  })();

  const rowOf = (account: ChatAccount): AccountRow =>
    account.app === "lark"
      ? larkRow(
          account,
          { botName, computerName, slow: slow.includes(account.id) },
          {
            enterSecret: () => start({ name: "larkSecret", account }),
            finish: () => start({ name: "larkFinish", account }),
            pair: () => start({ name: "larkPair", account }),
          },
        )
      : telegramRow(
          account,
          { botName, computerName, slow: slow.includes(account.id) },
          {
            enterToken: () => start({ name: "token", account }),
            pair: () => void pair(account),
            activateHere: () => start({ name: "useHere", account }),
          },
        );

  const settled = !offline && !isError;
  const has = (app: ChatApp) => accounts.some((account) => account.app === app);
  function whatToAdd(): ChatAppsPageState["add"] {
    if (!settled || !data || (has("telegram") && has("lark"))) return undefined;
    if (has("telegram")) return { label: "Add Lark", start: () => start({ name: "larkConnect" }) };
    if (has("lark")) return { label: "Add Telegram", start: () => start({ name: "token" }) };
    return { label: "Add chat app", start: () => start({ name: "choose" }) };
  }

  const setup = ((): LarkSetupView | undefined => {
    if (step?.name !== "larkConnect" && step?.name !== "larkFinish" && step?.name !== "larkPair")
      return undefined;
    // Without the computer the later steps have nothing to show, and the first keeps its values.
    if (offline && step.name !== "larkConnect") return undefined;
    const latest =
      step.name !== "larkConnect" && current?.app === "lark" ? { ...step, account: current } : step;
    return larkSetupView(
      latest,
      { ...lark, botName, computerName, offline, busy, pairing },
      {
        editAppId: lark.editAppId,
        editAppSecret: lark.editAppSecret,
        connect: () => void connectLark(),
        tryAgain: onTryAgain,
        go: start,
        close,
      },
    );
  })();

  return {
    accounts: accounts.map((account, index) => ({
      id: account.id,
      app: account.app,
      label: CHAT_APPS[account.app].label,
      handle: accountHandle(account),
      row: trouble ? (index === 0 ? trouble : withoutHelp(trouble)) : rowOf(account),
      notice: notice?.account === account.id ? notice.text : undefined,
      groupsHint:
        !trouble && account.app === "lark" && account.status === "connected"
          ? mentionHint(account, botName)
          : undefined,
      groups: groupRows(account.groups),
      editGroup:
        settled && !busy
          ? (group) => start({ name: "group", account, group, access: group.access })
          : undefined,
      remove: {
        label: `Remove ${CHAT_APPS[account.app].label}...`,
        start: settled && !busy ? () => start({ name: "remove", account }) : undefined,
      },
    })),
    empty:
      accounts.length > 0
        ? undefined
        : (trouble ?? { status: data ? "No chat apps yet" : "Checking..." }),
    add: whatToAdd(),
    // The account that a notice was about can be gone.
    notice: accounts.some(({ id }) => id === notice?.account) ? undefined : notice?.text,
    dialog:
      step && !setup
        ? dialogFor(
            step,
            {
              botName,
              computerName,
              offline,
              busy,
              unread: isError,
              problem,
              token,
              secret: { value: lark.appSecret, problem: lark.problem },
              expired,
              waiting,
            },
            {
              tryAgain: onTryAgain,
              readAgain: () => void api.accounts.refetch(),
              go: start,
              editToken: (value) => {
                setProblem(undefined);
                setToken(value);
              },
              checkToken: () => void checkToken(),
              editSecret: lark.editAppSecret,
              checkSecret: (account) => void connectLark(account),
              pair: (account) => void pair(account),
              waitForStart: () => setWaiting(true),
              activateHere: (account) => void activateHere(account),
              changeGroup: (account, group, access) => void changeGroup(account, group, access),
              remove: (account) => void remove(account),
            },
          )
        : undefined,
    setup,
    close,
    busy,
    problem,
    offline,
  };
}

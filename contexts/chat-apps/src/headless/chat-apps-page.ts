import { useEffect, useEffectEvent } from "react";

import type { AllowedGroup, ChatAccount, ChatApp } from "../contract.ts";
import {
  accountHints,
  larkRow,
  mentionHint,
  telegramRow,
  withoutHelp,
  type AccountRow,
  type PermissionHint,
} from "./account-row.ts";
import { accountHandle, CHAT_APPS } from "./apps.ts";
import { dialogFor, type Dialog } from "./dialogs.ts";
import { groupRows, type GroupRow } from "./group-rows.ts";
import type { BotChatAccounts } from "./index.ts";
import type { LarkSetupView } from "./lark-setup.ts";
import { endOf } from "./step-end.ts";
import { retry } from "./telegram-token.ts";
import { useLarkFlow, type Place } from "./use-lark-flow.ts";
import { useSlow } from "./use-slow.ts";
import { useSteps, type Notice } from "./use-steps.ts";
import { useTelegramFlow } from "./use-telegram-flow.ts";

/** One account with everything that belongs to it, down to what ends it. */
export interface AccountBlock {
  readonly id: string;
  readonly app: ChatApp;
  readonly label: string;
  readonly handle: string;
  readonly row: AccountRow;
  readonly notice: string | undefined;
  /** What does not work in the direct chat until it is allowed. */
  readonly hints: readonly PermissionHint[];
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

/** The accounts of a Bot on its chat apps, and whatever the owner is doing with one of them. */
export function useChatAppsPage(api: BotChatAccounts, place: Place): ChatAppsPageState {
  const { botName, computerName, offline, onTryAgain } = place;
  const { data, isError } = api.accounts;
  const accounts = data ?? [];
  const steps = useSteps(offline);
  const { busy, problem, start, setProblem, attempt } = steps;
  const slow = useSlow(accounts);
  const telegram = useTelegramFlow(api, steps, close);
  const lark = useLarkFlow(api, accounts, steps, place, close);

  /** What was typed for an account goes with the step. */
  function close(said?: Notice) {
    steps.end(said);
    telegram.clear();
    lark.form.clear();
  }

  const asked = steps.step;
  const current =
    asked && "account" in asked ? accounts.find(({ id }) => id === asked.account?.id) : undefined;
  const settled = !offline && !isError;
  const ended = endOf(asked, { botName, current, read: !!data, settled: settled && !busy });
  // What is over does not show for a moment longer, and stays over whatever comes next.
  const step = ended ? undefined : asked;
  const notice = ended?.notice ?? steps.notice;
  const leave = useEffectEvent(() => close(ended?.notice));
  const isOver = ended !== undefined;
  useEffect(() => {
    if (isOver) leave();
  }, [isOver]);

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
      () =>
        close({
          account: target.id,
          text: "Check the group's current access and try again.",
        }),
    );

  const remove = (target: ChatAccount) =>
    attempt(
      async () => {
        await api.remove(target.id);
        close({
          text: `${botName} ${CHAT_APPS[target.app].removed}. You can still read the conversations in Bot home.`,
        });
      },
      () =>
        setProblem(
          `Could not remove ${CHAT_APPS[target.app].label}. Check the connection and try again.`,
        ),
    );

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
            pair: () => void telegram.pair(account),
            activateHere: () => start({ name: "useHere", account }),
          },
        );

  const has = (app: ChatApp) => accounts.some((account) => account.app === app);
  function whatToAdd(): ChatAppsPageState["add"] {
    if (!settled || !data || (has("telegram") && has("lark"))) return undefined;
    if (has("telegram")) return { label: "Add Lark", start: () => start({ name: "larkConnect" }) };
    if (has("lark")) return { label: "Add Telegram", start: () => start({ name: "token" }) };
    return { label: "Add chat app", start: () => start({ name: "choose" }) };
  }

  const setup = lark.setup(step, current);

  return {
    accounts: accounts.map((account, index) => {
      const inUse = !trouble && account.app === "lark" && account.status === "connected";
      return {
        id: account.id,
        app: account.app,
        label: CHAT_APPS[account.app].label,
        handle: accountHandle(account),
        row: trouble ? (index === 0 ? trouble : withoutHelp(trouble)) : rowOf(account),
        notice: notice?.account === account.id ? notice.text : undefined,
        hints: inUse ? accountHints(account, botName) : [],
        groupsHint: inUse ? mentionHint(account, botName) : undefined,
        groups: groupRows(account.groups),
        editGroup:
          settled && !busy
            ? (group) => start({ name: "group", account, group, access: group.access })
            : undefined,
        remove: {
          label: `Remove ${CHAT_APPS[account.app].label}...`,
          start: settled && !busy ? () => start({ name: "remove", account }) : undefined,
        },
      };
    }),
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
              token: telegram.token,
              secret: { value: lark.form.appSecret, problem: lark.form.problem },
              expired: telegram.expired,
              waiting: telegram.waiting,
            },
            {
              tryAgain: onTryAgain,
              readAgain: () => void api.accounts.refetch(),
              go: start,
              editToken: telegram.editToken,
              checkToken: () => void telegram.checkToken(),
              editSecret: lark.form.editAppSecret,
              checkSecret: (account) => void lark.connect(account),
              pair: (account) => void telegram.pair(account),
              waitForStart: telegram.waitForStart,
              activateHere: (account) => void telegram.activateHere(account),
              changeGroup: (account, group, access) => void changeGroup(account, group, access),
              remove: (account) => void remove(account),
            },
          )
        : undefined,
    setup,
    close: () => close(),
    busy,
    problem,
    offline,
  };
}

// Feature Gallery entry for the Lark views of `IOSBotChatApps`: the accounts and the setup, with the data of the board.
import type { ChatAccount, LarkAccount } from "@sigo/chat-apps/contract";
import {
  larkSetupView,
  useChatAppsPage,
  type BotChatAccounts,
  type LarkSetupActions,
  type LarkSetupState,
  type LarkStep,
} from "@sigo/chat-apps/headless";
import { createSigoQueryClient } from "@sigo/state/react";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";

import { ChatAppsView } from "../../../bots/chat-apps-page.tsx";
import { LarkSetup } from "../../../bots/lark-setup.tsx";
import { noop } from "../fixtures.ts";
import type { GalleryEntry, GalleryState } from "../gallery-types.ts";

const PLACE = { botName: "Iris", computerName: "MacBook Pro" };
const cache = createSigoQueryClient();
const EVENT = "im.chat.member.bot.added_v1";

function lark(status: LarkAccount["status"], more: Partial<LarkAccount> = {}): LarkAccount {
  return {
    id: "lark",
    botId: "iris",
    name: "Iris for Payments",
    app: "lark",
    region: "lark",
    appId: "cli_sample",
    status,
    groups: [],
    ...more,
  };
}

const GROUPS: ChatAccount["groups"] = [
  { id: "payments", name: "Payments team", access: "answer_only", changeModel: false },
  { id: "release", name: "Release 0.2", access: "read", changeModel: false },
];
const TELEGRAM: ChatAccount = {
  id: "telegram",
  botId: "iris",
  name: "Iris",
  app: "telegram",
  username: "iris_example_bot",
  status: "connected",
  groups: [
    { id: "eng", name: "#eng", access: "answer_only", changeModel: false },
    { id: "pay", name: "Payments", access: "read", changeModel: false },
  ],
};

function Page({
  accounts,
  offline = false,
}: {
  readonly accounts: ChatAccount[];
  readonly offline?: boolean;
}) {
  return (
    <QueryClientProvider client={cache}>
      <Accounts accounts={accounts} offline={offline} />
    </QueryClientProvider>
  );
}

const nothing = async () => undefined;
const never = () => Promise.reject(new Error("The Gallery has no computer."));

function Accounts({
  accounts,
  offline,
}: {
  readonly accounts: ChatAccount[];
  readonly offline: boolean;
}) {
  const queryKey = ["gallery", "chat-apps", accounts];
  const api: BotChatAccounts = {
    queryKey,
    accounts: useQuery<ChatAccount[] | null>({
      queryKey,
      queryFn: () => accounts,
      initialData: accounts,
    }),
    connect: never,
    pairingLink: never,
    pairingCode: never,
    updateGroup: nothing,
    remove: nothing,
    activateHere: nothing,
    checkLarkSetup: nothing,
  };
  const page = useChatAppsPage(api, { ...PLACE, offline, onTryAgain: noop });
  return (
    <ChatAppsView
      page={page}
      botName={PLACE.botName}
      outsideConversations={accounts.length > 0 ? 3 : 0}
      onOpenOutside={noop}
      onOpenModel={noop}
    />
  );
}

const ACTIONS: LarkSetupActions = {
  editAppId: noop,
  editAppSecret: noop,
  connect: noop,
  tryAgain: noop,
  go: noop,
  close: noop,
};

const setup = (
  view: string,
  step: LarkStep,
  state: Partial<LarkSetupState> = {},
): GalleryState => ({
  label: `view=${view}`,
  render: () => (
    <LarkSetup
      busy={state.busy ?? false}
      view={larkSetupView(
        step,
        {
          ...PLACE,
          offline: false,
          busy: false,
          appId: "",
          appSecret: "",
          problem: undefined,
          pairing: { code: undefined, failed: false },
          ...state,
        },
        ACTIONS,
      )}
    />
  ),
});

const account = (view: string, ...accounts: ChatAccount[]): GalleryState => ({
  label: `view=${view}`,
  render: () => <Page accounts={accounts} />,
});

const CONNECT: LarkStep = { name: "larkConnect" };
const FILLED = { appId: "cli_sample", appSecret: "sample" };
const finish = (found?: LarkAccount["setup"]): LarkStep => ({
  name: "larkFinish",
  account: lark("setup_unfinished", found && { setup: found }),
});
const published = (missingEvents: string[]): LarkAccount["setup"] => ({
  missingPermissions: [],
  version: { state: "published", name: "1.0.0", missingEvents },
});
/** As many as the setup asks for: none of them counts before a version is published. */
const NOT_GRANTED = Array.from({ length: 11 }, (_, index) => `permission-${index}`);
const WAITING: LarkAccount["setup"] = {
  missingPermissions: NOT_GRANTED,
  version: { state: "waiting", name: "1.0.0" },
};

export const chatAppsGalleryEntry: GalleryEntry = {
  component: "ChatAppsPage",
  states: [
    setup("larkCreate", CONNECT),
    setup("larkChecking", CONNECT, { ...FILLED, busy: true }),
    setup("larkRefused", CONNECT, { ...FILLED, problem: { kind: "refused" } }),
    setup("larkUnreachable", CONNECT, {
      ...FILLED,
      problem: {
        kind: "other",
        text: "MacBook Pro could not reach Lark. Check its connection, then connect again.",
      },
    }),
    setup("larkFinish", finish({ missingPermissions: NOT_GRANTED, version: { state: "none" } })),
    setup("larkMissing", finish(published([EVENT]))),
    setup("larkUnread", finish({})),
    setup("larkPermissions", finish({ missingPermissions: [] })),
    setup("larkAdmin", finish(WAITING)),
    setup("larkReady", finish(published([]))),
    setup(
      "larkPair",
      { name: "larkPair", account: lark("not_paired") },
      {
        pairing: {
          code: {
            code: "482719",
            url: "https://applink.larksuite.com/client/bot/open?appId=cli_sample",
            expiresAtMs: 1,
          },
          failed: false,
        },
      },
    ),
    account("lark", TELEGRAM, lark("connected", { groups: GROUPS })),
    account("larkUnfinished", lark("setup_unfinished", { setup: { version: { state: "none" } } })),
    account("larkWaiting", lark("waiting_for_approval", { setup: WAITING })),
    account("larkUnpaired", lark("not_paired")),
    account("larkConnecting", lark("connecting", { groups: GROUPS })),
    account("larkNeeded", lark("credential_needed", { groups: GROUPS })),
    account("larkRejected", lark("credential_rejected", { groups: GROUPS })),
    account("larkDisabled", lark("turned_off", { groups: GROUPS })),
    account(
      "larkMention",
      lark("connected", {
        groups: GROUPS,
        setup: { missingPermissions: ["im:message.group_msg"] },
      }),
    ),
    {
      label: "view=larkOffline",
      render: () => <Page accounts={[TELEGRAM, lark("connected", { groups: GROUPS })]} offline />,
    },
  ],
};

import {
  useBotChatAccounts,
  useChatAppsPage,
  type AccountBlock,
  type ChatAppsPageState,
  type PermissionHint,
} from "@sigo/chat-apps/headless";
import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { ChevronsUpDown } from "lucide-react";

import { cn } from "../../ui/index.ts";
import { BotHomePage } from "./bot-home-card.tsx";
import { BOT_HOME_TITLES } from "./bot-home-view.ts";
import {
  BOT_SETTINGS_PILL_ACTION_CLASS,
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BOT_SETTINGS_VALUE_MENU_CLASS,
  BotSettingsPageRow,
  BotSettingsRowText,
  BotSettingsSection,
} from "./bot-settings-section.tsx";
import { ChatAppMark } from "./chat-app-mark.tsx";
import { ChatAppsDialog } from "./chat-apps-dialog.tsx";

interface Props {
  readonly rpc: DaemonRpcClient;
  readonly environmentKey: string;
  readonly bot: { readonly id: string; readonly name: string };
  readonly computerName: string;
  readonly offline: boolean;
  /** How many conversations other people had with it. They stay when their app is removed. */
  readonly outsideConversations: number | undefined;
  readonly onOpenOutside: () => void;
  readonly onTryAgain: () => void;
  readonly onOpenModel: () => void;
  readonly onBack: () => void;
}

/** A line above what is not one of the accounts. */
const RULED = "mt-2 border-0 border-t border-solid border-line-hair pt-3";

/** Where people reach the Bot (decisions 0220 and 0226), as a page of Settings (decision 0225). */
export function ChatAppsPage({
  rpc,
  environmentKey,
  bot,
  computerName,
  offline,
  outsideConversations = 0,
  onOpenOutside,
  onTryAgain,
  onOpenModel,
  onBack,
}: Props) {
  const api = useBotChatAccounts(environmentKey, rpc, bot.id, !offline);
  const page = useChatAppsPage(api, { botName: bot.name, computerName, offline, onTryAgain });
  return (
    <BotHomePage title={BOT_HOME_TITLES.chatApps} to={BOT_HOME_TITLES.settings} onBack={onBack}>
      {page.accounts.map((account) => (
        <Account
          key={account.id}
          account={account}
          page={page}
          botName={bot.name}
          onOpenModel={onOpenModel}
        />
      ))}
      {page.empty && (
        <BotSettingsSection label={BOT_HOME_TITLES.chatApps} quiet>
          <div className={BOT_SETTINGS_ROW_CLASS}>
            {page.add ? (
              <>
                <BotSettingsRowText title={page.empty.status} soft />
                <button
                  type="button"
                  className={BOT_SETTINGS_PILL_ACTION_CLASS}
                  onClick={page.add.start}
                >
                  {page.add.label}
                </button>
              </>
            ) : (
              page.empty.status
            )}
          </div>
          <NextStep row={page.empty} busy={page.busy} />
        </BotSettingsSection>
      )}
      {(page.accounts.length > 0 || outsideConversations > 0) && (
        <div className={RULED}>
          <BotSettingsPageRow
            title={BOT_HOME_TITLES.outsideList}
            value={outsideConversations}
            data-slot="bot-outside-row"
            onOpen={onOpenOutside}
          />
        </div>
      )}
      {page.accounts.length > 0 && page.add && (
        <button
          type="button"
          className={cn(BOT_SETTINGS_ROW_BUTTON_CLASS, RULED, "rounded-none font-medium")}
          onClick={page.add.start}
        >
          {page.add.label}
        </button>
      )}
      {!page.dialog && !page.setup && page.problem && (
        <p role="alert" className="m-0 px-2 text-label text-danger">
          {page.problem}
        </p>
      )}
      {page.notice && <NoticeLine>{page.notice}</NoticeLine>}
      <ChatAppsDialog page={page} />
    </BotHomePage>
  );
}

function NoticeLine({ children }: { readonly children: string }) {
  return (
    <p role="status" className="m-0 px-2 text-label text-fg-muted">
      {children}
    </p>
  );
}

function NextStep({
  row,
  busy,
}: {
  readonly row: Omit<AccountBlock["row"], "status">;
  readonly busy: boolean;
}) {
  if (!row.help) return null;
  return (
    <div className="flex flex-col items-start gap-2 px-2 pb-2 text-label text-fg-muted">
      <p className="m-0">{row.help}</p>
      {row.url && (
        <a
          href={row.url}
          target="_blank"
          rel="noreferrer"
          className={BOT_SETTINGS_PILL_ACTION_CLASS}
        >
          {row.label}
        </a>
      )}
      {row.action && (
        <button
          type="button"
          disabled={busy}
          className={BOT_SETTINGS_PILL_ACTION_CLASS}
          onClick={row.action}
        >
          {row.label}
        </button>
      )}
    </div>
  );
}

function Hint({ hint: { text, label, url } }: { readonly hint: PermissionHint }) {
  return <NextStep row={{ help: text, label, url }} busy={false} />;
}

/** One account: its state, its groups, and what ends it, by name and last. */
function Account({
  account,
  page,
  botName,
  onOpenModel,
}: {
  readonly account: AccountBlock;
  readonly page: ChatAppsPageState;
  readonly botName: string;
  readonly onOpenModel: () => void;
}) {
  const { row, hints, groups, groupsHint, editGroup, remove } = account;
  return (
    <section
      aria-label={account.label}
      className="flex flex-col gap-2 not-first:mt-2 not-first:border-t not-first:border-line-hair not-first:pt-3"
    >
      <div>
        <div className={BOT_SETTINGS_ROW_CLASS}>
          <ChatAppMark app={account.app} />
          <BotSettingsRowText title={account.label} sub={account.handle} />
          <span
            role="status"
            className={cn(
              "flex items-center gap-1.25 text-body",
              row.bad ? "text-danger" : "text-fg-muted",
            )}
          >
            {row.connected && (
              <span aria-hidden="true" className="size-1.5 rounded-capsule bg-status-done" />
            )}
            {row.status}
          </span>
        </div>
        <NextStep row={row} busy={page.busy} />
        {hints.map((hint) => (
          <Hint key={hint.url} hint={hint} />
        ))}
        {account.notice && <NoticeLine>{account.notice}</NoticeLine>}
      </div>
      {groups.length > 0 && (
        <BotSettingsSection label="Allowed groups" lined>
          {groupsHint && <Hint hint={groupsHint} />}
          {groups.map((group) => {
            const access = group.access === "read" ? "Can read" : "Answer only";
            return (
              <div key={group.id}>
                <div className={BOT_SETTINGS_ROW_CLASS}>
                  <bdi className="min-w-0 flex-1 wrap-anywhere">{group.label}</bdi>
                  <button
                    type="button"
                    className={BOT_SETTINGS_VALUE_MENU_CLASS}
                    aria-haspopup="dialog"
                    aria-label={`${group.label} access, ${access}`}
                    disabled={!editGroup}
                    onClick={() => editGroup?.(group)}
                  >
                    {access}
                    <ChevronsUpDown aria-hidden="true" className="size-3" />
                  </button>
                </div>
                {group.changeModel && (
                  <div className="flex flex-col items-start gap-2 px-2 pb-2">
                    <p className="m-0 text-label text-danger">
                      {botName} cannot use this model in groups.
                    </p>
                    <button
                      type="button"
                      disabled={page.offline}
                      className={BOT_SETTINGS_PILL_ACTION_CLASS}
                      onClick={onOpenModel}
                    >
                      Change model
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </BotSettingsSection>
      )}
      <button
        type="button"
        disabled={!remove.start}
        className={cn(BOT_SETTINGS_ROW_BUTTON_CLASS, "text-danger")}
        onClick={remove.start}
      >
        {remove.label}
      </button>
    </section>
  );
}

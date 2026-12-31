// Where people reach a Bot (decision 0220), as a row and a page of its Settings (decision 0225).
import {
  chatAppsSummary,
  useBotChatAccounts,
  useChatAppsPage,
  type AccountBlock,
  type ChatAppsPageState,
} from "@sigo/chat-apps/headless";
import { Pressable, Text, View } from "react-native";

import { useNetworkReconnect } from "../app-signals.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { openLink } from "../platform/open-link.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Icon, SettingsGroup, SettingsRow } from "../ui/index.ts";
import { HomeProblem, HomeScroll, HomeText } from "./bot-home-parts.tsx";
import { ChatAppsDialog } from "./chat-apps-dialog.tsx";
import { AppMark } from "./chat-apps-parts.tsx";
import type { ConnectorsTarget } from "./connectors/connectors-sheet.tsx";
import { LarkSetup } from "./lark-setup.tsx";

interface ChatAppsTarget {
  readonly place: Omit<ConnectorsTarget, "bot">;
  readonly bot: ConnectorsTarget["bot"];
}

function useChatAccounts({ place, bot }: ChatAppsTarget) {
  const phoneOnline = useNetworkReconnect().online;
  const offline = !place.online || !phoneOnline;
  const { id, rpc } = relayConnectionFor(place.service, place.environmentId);
  return { offline, api: useBotChatAccounts(id, rpc, bot.id, !offline) };
}

/** The names of its chat apps, with the dot of what waits when one does not work, or `None`. */
export function ChatAppsRow({
  onOpen,
  ...target
}: ChatAppsTarget & { readonly onOpen: () => void }) {
  const { value, needsYou } = chatAppsSummary(useChatAccounts(target).api.accounts.data);
  return (
    <SettingsRow
      last={false}
      testID="bot-chat-apps"
      accessibilityRole="button"
      accessibilityLabel={`Chat apps${value ? `, ${value}` : ""}${needsYou ? ". Needs you" : ""}`}
      label="Chat apps"
      {...(value !== undefined && { value })}
      trailingDot={needsYou}
      chevron
      onPress={onOpen}
    />
  );
}

export function ChatAppsPage({
  onTryAgain,
  outsideConversations,
  onOpenOutside,
  onOpenModel,
  ...target
}: ChatAppsTarget & {
  readonly onTryAgain: () => void;
} & Omit<ChatAppsViewProps, "page" | "botName">) {
  const { bot, place } = target;
  // Both hooks stay in one component: a step that follows a write has to see the accounts after it.
  const { api, offline } = useChatAccounts(target);
  const page = useChatAppsPage(api, {
    botName: bot.name,
    computerName: place.computerName,
    offline,
    onTryAgain,
  });
  return (
    <ChatAppsView
      page={page}
      botName={bot.name}
      outsideConversations={outsideConversations}
      onOpenOutside={onOpenOutside}
      onOpenModel={onOpenModel}
    />
  );
}

interface ChatAppsViewProps {
  readonly page: ChatAppsPageState;
  readonly botName: string;
  /** How many conversations other people had with it. They stay when their app is removed. */
  readonly outsideConversations: number;
  readonly onOpenOutside: () => void;
  readonly onOpenModel: () => void;
}

export function ChatAppsView(props: ChatAppsViewProps) {
  const { page } = props;
  if (page.setup) return <LarkSetup view={page.setup} busy={page.busy} />;
  if (page.dialog)
    return (
      <HomeScroll key="dialog">
        <ChatAppsDialog flow={page} dialog={page.dialog} />
      </HomeScroll>
    );
  return (
    <HomeScroll key="accounts">
      <Accounts {...props} />
    </HomeScroll>
  );
}

function Accounts({
  page,
  botName,
  outsideConversations,
  onOpenOutside,
  onOpenModel,
}: ChatAppsViewProps) {
  const add = page.add && (
    <SettingsRow
      testID="chat-apps-add"
      accessibilityRole="button"
      label={page.add.label}
      onPress={page.add.start}
    />
  );
  return (
    <View className="gap-5">
      {page.accounts.map((account, index) => (
        <View key={account.id} className={index > 0 ? "mt-2" : ""}>
          <Account account={account} page={page} botName={botName} onOpenModel={onOpenModel} />
        </View>
      ))}
      {page.empty && (
        <View className="gap-2">
          <SettingsGroup onSheet>
            <SettingsRow label={page.empty.status} />
            {add}
            {nextStep(page.empty, page.busy)}
          </SettingsGroup>
          {page.empty.help && <HomeText>{page.empty.help}</HomeText>}
        </View>
      )}
      {(!page.empty || outsideConversations > 0) && (
        <SettingsGroup onSheet>
          <SettingsRow
            testID="chat-apps-outside"
            accessibilityRole="button"
            label="Outside conversations"
            value={String(outsideConversations)}
            chevron
            onPress={onOpenOutside}
          />
        </SettingsGroup>
      )}
      {!page.empty && add && (
        <View className="mt-2">
          <SettingsGroup onSheet>{add}</SettingsGroup>
        </View>
      )}
      {page.notice && <NoticeLine>{page.notice}</NoticeLine>}
      {page.problem && <HomeProblem>{page.problem}</HomeProblem>}
    </View>
  );
}

function NoticeLine({ children }: { readonly children: string }) {
  return (
    <Text accessibilityLiveRegion="polite" className="px-1 text-body text-fg-muted">
      {children}
    </Text>
  );
}

/** Not a component: the group draws its dividers between the rows it can see. */
function nextStep(row: AccountBlock["row"], busy: boolean) {
  const { action, url } = row;
  if (!row.label || (!action && !url)) return null;
  return (
    <SettingsRow
      accessibilityRole="button"
      accessibilityState={{ disabled: busy }}
      label={row.label}
      onPress={() => {
        if (busy) return;
        if (url) void openLink(url);
        else action?.();
      }}
    />
  );
}

/** Under the state of an account, or above its groups: why it is so, and the one press that leads on. */
function WhatToDo({
  row: { help, label, action, url },
  busy,
  className = "px-4 pb-3",
}: {
  readonly row: Omit<AccountBlock["row"], "status">;
  readonly busy: boolean;
  readonly className?: string;
}) {
  if (!help) return null;
  return (
    <View className={className}>
      <Text className="text-body text-fg-muted">{help}</Text>
      {label && (action ?? url) && (
        <Pressable
          accessibilityRole={url ? "link" : "button"}
          accessibilityLabel={label}
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          onPress={() => {
            if (url) void openLink(url);
            else action?.();
          }}
          className="-mb-3 min-h-[44px] justify-center self-start active:opacity-70"
        >
          <Text className={`text-body font-semibold ${busy ? "text-fg-disabled" : "text-fg"}`}>
            {label}
          </Text>
        </Pressable>
      )}
    </View>
  );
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
  const colors = useThemeColors();
  return (
    <View className="gap-5">
      <View className="gap-2">
        <SettingsGroup onSheet>
          <SettingsRow
            leading={<AppMark app={account.app} />}
            label={account.label}
            sub={<Text className="text-body text-fg-muted">{account.handle}</Text>}
            control={
              <View className="flex-row items-center gap-1.5">
                {row.connected && <View className="size-1.5 rounded-full bg-status-done" />}
                <Text
                  accessibilityLiveRegion="polite"
                  className={`text-body ${row.bad ? "text-danger" : "text-fg-muted"}`}
                >
                  {row.status}
                </Text>
              </View>
            }
          />
          <WhatToDo row={row} busy={page.busy} />
          {hints.map(({ text, label, url }) => (
            <WhatToDo key={url} row={{ help: text, label, url }} busy={false} />
          ))}
        </SettingsGroup>
        {account.notice && <NoticeLine>{account.notice}</NoticeLine>}
      </View>
      {groups.length > 0 && (
        <SettingsGroup
          onSheet
          caption="Allowed groups"
          note={
            groupsHint && (
              <WhatToDo
                row={{ help: groupsHint.text, label: groupsHint.label, url: groupsHint.url }}
                busy={page.busy}
                className="px-1 pb-4"
              />
            )
          }
        >
          {groups.map((group, index) => {
            const access = group.access === "read" ? "Can read" : "Answer only";
            return (
              <View key={group.id}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${group.label} access, ${access}`}
                  disabled={!editGroup}
                  onPress={() => editGroup?.(group)}
                  className={`min-h-[48px] flex-row items-center gap-2 px-4 py-2 ${index > 0 ? "border-t border-line-hair" : ""}`}
                >
                  <Text className="min-w-0 flex-1 text-title text-fg">{group.label}</Text>
                  <Text
                    className={`text-title ${editGroup ? "text-fg-muted" : "text-fg-disabled"}`}
                  >
                    {access}
                  </Text>
                  <Icon
                    accessible={false}
                    name="chevron-expand"
                    size={14}
                    color={colors.fgSubtle}
                  />
                </Pressable>
                {group.changeModel && (
                  <View className="items-start px-4 pb-2">
                    <Text className="text-body text-danger">
                      {`${botName} cannot use this model in groups.`}
                    </Text>
                    <Button variant="ghost" disabled={page.offline} onPress={onOpenModel}>
                      Change model
                    </Button>
                  </View>
                )}
              </View>
            );
          })}
        </SettingsGroup>
      )}
      <SettingsGroup onSheet>
        <SettingsRow
          testID={`chat-apps-remove-${account.app}`}
          accessibilityRole="button"
          accessibilityState={{ disabled: !remove.start }}
          label={
            remove.start ? (
              remove.label
            ) : (
              <Text className="text-title text-fg-disabled">{remove.label}</Text>
            )
          }
          destructive
          onPress={() => remove.start?.()}
        />
      </SettingsGroup>
    </View>
  );
}

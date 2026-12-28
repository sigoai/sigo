// Where people reach a Bot (decision 0220), as a row and a page of its Settings (decision 0225).
import { useBotChatAccounts, useTelegramSetup, type TelegramSetup } from "@sigo/chat-apps/headless";
import * as Clipboard from "expo-clipboard";
import { Alert, Pressable, Text, TextInput, View } from "react-native";

import { useNetworkReconnect } from "../app-signals.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { openLink } from "../platform/open-link.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Icon, QrCard, SettingsGroup, SettingsRow } from "../ui/index.ts";
import { HomeProblem, HomeText } from "./bot-home-parts.tsx";
import type { ConnectorsTarget } from "./connectors/connectors-sheet.tsx";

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

/** `Telegram`, with the dot of what waits when it does not work, or `None`. */
export function ChatAppsRow({
  onOpen,
  ...target
}: ChatAppsTarget & { readonly onOpen: () => void }) {
  const { data } = useChatAccounts(target).api.accounts;
  const account = data?.[0];
  const needsYou =
    account !== undefined && account.status !== "connected" && account.status !== "connecting";
  const value = data && (account ? "Telegram" : "None");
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
  onOpenModel,
  ...target
}: ChatAppsTarget & {
  readonly onTryAgain: () => void;
  readonly onOpenModel: () => void;
}) {
  const { bot, place } = target;
  const { api, offline } = useChatAccounts(target);
  const flow = useTelegramSetup(api, {
    botName: bot.name,
    computerName: place.computerName,
    offline,
    onTryAgain,
  });
  return flow.dialog ? (
    <SetupDialog flow={flow} dialog={flow.dialog} />
  ) : (
    <Account flow={flow} botName={bot.name} onOpenModel={onOpenModel} />
  );
}

function Account({
  flow,
  botName,
  onOpenModel,
}: {
  readonly flow: TelegramSetup;
  readonly botName: string;
  readonly onOpenModel: () => void;
}) {
  const { account, row, busy, groups, problem, notice } = flow;
  const colors = useThemeColors();
  return (
    <View className="gap-5">
      <View className="gap-2">
        <SettingsGroup onSheet>
          <SettingsRow
            label={account ? "Telegram" : row.status}
            {...(account && {
              sub: <Text className="text-body text-fg-muted">{`@${account.username}`}</Text>,
              value: (
                <View className="flex-row items-center gap-1.5">
                  {row.connected && <View className="size-1.5 rounded-full bg-status-done" />}
                  <Text accessibilityLiveRegion="polite" className="text-body text-fg-muted">
                    {row.status}
                  </Text>
                </View>
              ),
            })}
          />
          {flow.add && (
            <SettingsRow
              testID="chat-apps-add"
              accessibilityRole="button"
              label="Add chat app"
              onPress={flow.add}
            />
          )}
          {row.action && row.label && (
            <SettingsRow
              accessibilityRole="button"
              accessibilityState={{ disabled: busy }}
              label={row.label}
              onPress={() => !busy && row.action?.()}
            />
          )}
        </SettingsGroup>
        {row.help && <HomeText>{row.help}</HomeText>}
        {notice && (
          <Text accessibilityLiveRegion="polite" className="px-1 text-body text-fg-muted">
            {notice}
          </Text>
        )}
        {problem && <HomeProblem>{problem}</HomeProblem>}
      </View>
      {groups.length > 0 && (
        <SettingsGroup onSheet caption="Allowed groups">
          {groups.map((group, index) => {
            const access = group.access === "read" ? "Can read" : "Answer only";
            return (
              <View key={group.id}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${group.label} access, ${access}`}
                  disabled={!flow.editGroup}
                  onPress={() => flow.editGroup?.(group)}
                  className={`min-h-[48px] flex-row items-center gap-2 px-4 py-2 ${index > 0 ? "border-t border-line-hair" : ""}`}
                >
                  <Text className="min-w-0 flex-1 text-title text-fg">{group.label}</Text>
                  <Text className="text-title text-fg-subtle">{access}</Text>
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
                    <Button variant="ghost" disabled={flow.offline} onPress={onOpenModel}>
                      Change model
                    </Button>
                  </View>
                )}
              </View>
            );
          })}
        </SettingsGroup>
      )}
      {flow.remove && (
        <SettingsGroup onSheet>
          <SettingsRow
            accessibilityRole="button"
            accessibilityState={{ disabled: flow.offline || busy }}
            label="Remove..."
            destructive
            onPress={() => !flow.offline && !busy && flow.remove?.()}
          />
        </SettingsGroup>
      )}
    </View>
  );
}

function SetupDialog({
  flow,
  dialog,
}: {
  readonly flow: TelegramSetup;
  readonly dialog: NonNullable<TelegramSetup["dialog"]>;
}) {
  const { field, url } = dialog;
  const colors = useThemeColors();
  async function paste() {
    if (!field) return;
    try {
      const value = await Clipboard.getStringAsync();
      if (value.trim()) field.edit(value);
      else Alert.alert("Nothing to paste", "Copy the token first.");
    } catch {
      Alert.alert("Could not read the clipboard", "Paste into the field instead.");
    }
  }

  return (
    <View className="px-1">
      <Text accessibilityRole="header" className="text-headline font-bold text-fg">
        {dialog.title}
      </Text>
      <Text className="mt-1 text-title text-fg-muted">{dialog.lead}</Text>
      {dialog.choices && (
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel="Group access"
          className="mt-4 gap-2"
        >
          {dialog.choices.map((choice) => (
            <Pressable
              key={choice.name}
              accessibilityRole="radio"
              accessibilityState={{ checked: choice.checked }}
              disabled={flow.busy}
              className={
                choice.checked
                  ? "flex-row items-center gap-3 rounded-card bg-fill-strong p-3.5"
                  : "flex-row items-center gap-3 rounded-card p-3.5"
              }
              onPress={choice.choose}
            >
              <View className="min-w-0 flex-1">
                <Text className="text-body font-semibold text-fg">{choice.name}</Text>
                <Text className="text-label text-fg-muted">{choice.detail}</Text>
              </View>
              {choice.checked && (
                <Icon accessible={false} name="checkmark" size={18} color={colors.fg} />
              )}
            </Pressable>
          ))}
        </View>
      )}
      {field && (
        <>
          <Button variant="link" onPress={() => void openLink("https://t.me/BotFather")}>
            Open BotFather
          </Button>
          <Text className="mt-5 text-label text-fg-muted">Bot token</Text>
          <View className="mt-1 min-h-[56px] flex-row items-center gap-2 rounded-card bg-fill-faint px-3.5">
            <TextInput
              testID="chat-apps-token"
              accessibilityLabel="Bot token"
              placeholder="Paste the token"
              placeholderTextColor={colors.fgMuted}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              editable={!flow.busy}
              value={field.token}
              onChangeText={field.edit}
              className="min-w-0 flex-1 text-body text-fg"
            />
            <Button
              variant="ghost"
              testID="chat-apps-paste"
              disabled={flow.busy}
              onPress={() => void paste()}
            >
              Paste
            </Button>
          </View>
          <Text
            accessibilityLiveRegion="polite"
            className={
              flow.problem ? "mt-1 text-label text-danger" : "mt-1 text-label text-fg-muted"
            }
          >
            {field.help}
          </Text>
          {field.disclosure.map((text) => (
            <Text key={text} className="mt-1 text-label text-fg-muted">
              {text}
            </Text>
          ))}
        </>
      )}
      {url && (
        <View className="mt-4 items-center gap-2">
          <QrCard testID="chat-apps-qr" value={url} />
          <Text className="text-center text-label text-fg-muted">
            Scan on another device or open Telegram here. The link works once, for 10 minutes.
          </Text>
        </View>
      )}
      {!field && flow.problem && (
        <Text accessibilityRole="alert" className="mt-2 text-label text-danger">
          {flow.problem}
        </Text>
      )}
      <View className="mt-5 gap-1">
        <Button
          full
          testID="chat-apps-confirm"
          variant={dialog.destructive ? "destructive" : "primary"}
          loading={flow.busy}
          disabled={dialog.disabled ?? false}
          onPress={() => {
            dialog.confirm?.();
            if (url) void openLink(url);
          }}
        >
          {dialog.label}
        </Button>
        {dialog.removeGroup && (
          <Button full variant="ghost" disabled={flow.busy} onPress={dialog.removeGroup}>
            Remove group...
          </Button>
        )}
        <Button full variant="ghost" disabled={flow.busy} onPress={flow.close}>
          Cancel
        </Button>
      </View>
    </View>
  );
}

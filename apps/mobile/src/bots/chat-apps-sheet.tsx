import { useBotChatAccounts, useTelegramSetup, type TelegramSetup } from "@sigo/chat-apps/headless";
import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import * as Clipboard from "expo-clipboard";
import { useState, type ReactNode } from "react";
import { Alert, Pressable, Text, TextInput, View } from "react-native";

import { openLink } from "../platform/open-link.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Icon, QrCard, SheetScrollView } from "../ui/index.ts";

interface Props {
  readonly rpc: DaemonRpcClient;
  readonly modelSettings?: ReactNode;
  readonly environmentKey: string;
  readonly bot: { readonly id: string; readonly name: string };
  readonly computerName: string;
  readonly offline: boolean;
  readonly onTryAgain: () => void;
  readonly onClose: () => void;
}

export function ChatAppsPage({
  rpc,
  environmentKey,
  bot,
  computerName,
  offline,
  onTryAgain,
  onClose,
  modelSettings,
}: Props) {
  const api = useBotChatAccounts(environmentKey, rpc, bot.id, !offline);
  const flow = useTelegramSetup(api, { botName: bot.name, computerName, offline, onTryAgain });
  const { dialog } = flow;
  const [showModel, setShowModel] = useState(false);
  const colors = useThemeColors();
  if (showModel && modelSettings) {
    return (
      <SheetScrollView key="model" contentContainerClassName="px-5 pb-6 pt-4">
        <Button variant="ghost" onPress={() => setShowModel(false)}>
          Back to Chat apps
        </Button>
        {modelSettings}
      </SheetScrollView>
    );
  }
  return (
    <SheetScrollView key="chat-apps" contentContainerClassName="px-5 pb-6 pt-4">
      <View className="min-h-[44px] flex-row items-center gap-3">
        <Text accessibilityRole="header" className="flex-1 text-headline font-bold text-fg">
          {dialog?.title ?? "Chat apps"}
        </Text>
        {!dialog && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            onPress={onClose}
            className="size-11 items-center justify-center rounded-full bg-fill-strong"
          >
            <Icon accessible={false} name="close" size={18} color={colors.fg} />
          </Pressable>
        )}
      </View>
      <Text className="mt-1 text-title text-fg-muted">
        {dialog?.lead ?? `${bot.name} on ${computerName}`}
      </Text>
      {dialog ? (
        <SetupDialog flow={flow} dialog={dialog} />
      ) : (
        <AccountRow
          flow={flow}
          botName={bot.name}
          onClose={modelSettings ? () => setShowModel(true) : onClose}
        />
      )}
    </SheetScrollView>
  );
}

function AccountRow({
  flow,
  botName,
  onClose,
}: {
  readonly flow: TelegramSetup;
  readonly botName: string;
  readonly onClose: () => void;
}) {
  const { account, row, busy, problem, notice } = flow;
  const colors = useThemeColors();
  return (
    <>
      <View className="mt-4 rounded-card bg-fill-faint px-3.5">
        <View className="min-h-[52px] flex-row items-center gap-2">
          {account ? (
            <>
              <View className="flex-1">
                <Text className="text-body font-semibold text-fg">Telegram</Text>
                <Text className="text-label text-fg-muted">@{account.username}</Text>
              </View>
              {row.connected && <View className="size-1.5 rounded-full bg-status-done" />}
              <Text accessibilityLiveRegion="polite" className="text-body text-fg-muted">
                {row.status}
              </Text>
            </>
          ) : (
            <>
              <Text className="flex-1 text-body text-fg-muted">{row.status}</Text>
              {flow.add && (
                <Button variant="ghost" testID="chat-apps-add" onPress={flow.add}>
                  Add chat app
                </Button>
              )}
            </>
          )}
        </View>
        {row.help && <Text className="text-body text-fg-muted">{row.help}</Text>}
        {row.action && (
          <Button variant="ghost" disabled={busy} onPress={row.action}>
            {row.label}
          </Button>
        )}
        {account && account.groups.length > 0 && (
          <View className="border-t border-line-hair py-2">
            <Text className="text-label font-semibold text-fg-subtle">Allowed groups</Text>
            {account.groups.map((group) => {
              const access = group.access === "read" ? "Can read" : "Answer only";
              return (
                <View key={group.id} className="border-b border-line-hair last:border-b-0">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${group.name} access, ${access}`}
                    disabled={flow.offline || busy}
                    onPress={() => flow.editGroup(group)}
                    className="min-h-11 flex-row items-center gap-2"
                  >
                    <Text className="min-w-0 flex-1 text-body text-fg">{group.name}</Text>
                    <Text className="text-body text-fg-muted">{access}</Text>
                    <Icon
                      accessible={false}
                      name="chevron-down"
                      size={12}
                      color={colors.fgSubtle}
                    />
                  </Pressable>
                  {group.changeModel && (
                    <View className="items-start">
                      <Text className="text-label text-danger">
                        {botName} cannot use this model in groups.
                      </Text>
                      <Button variant="ghost" disabled={flow.offline} onPress={onClose}>
                        Change model
                      </Button>
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        )}
        {flow.remove && (
          <View className="items-start border-t border-line-hair">
            <Button variant="ghost" disabled={flow.offline || busy} onPress={flow.remove}>
              Remove...
            </Button>
          </View>
        )}
      </View>
      {notice && (
        <Text accessibilityLiveRegion="polite" className="mt-2 text-body text-fg-muted">
          {notice}
        </Text>
      )}
      {problem && (
        <Text accessibilityRole="alert" className="mt-2 text-body text-danger">
          {problem}
        </Text>
      )}
    </>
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
    <>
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
    </>
  );
}

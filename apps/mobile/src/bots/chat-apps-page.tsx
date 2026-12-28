// Where people reach a Bot (decision 0220), as a row and a page of its Settings (decision 0225).
import {
  CHAT_APP_GLYPHS,
  chatAppsSummary,
  useBotChatAccounts,
  useChatAppsPage,
  type AccountBlock,
  type ChatAppsPageState,
} from "@sigo/chat-apps/headless";
import * as Clipboard from "expo-clipboard";
import { Alert, Pressable, Text, TextInput, View } from "react-native";
import Svg, { Path } from "react-native-svg";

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
  onOpenModel,
  ...target
}: ChatAppsTarget & {
  readonly onTryAgain: () => void;
  readonly onOpenModel: () => void;
}) {
  const { bot, place } = target;
  const { api, offline } = useChatAccounts(target);
  const page = useChatAppsPage(api, {
    botName: bot.name,
    computerName: place.computerName,
    offline,
    onTryAgain,
  });
  if (page.setup) return <LarkSetupElsewhere flow={page} />;
  if (page.dialog) return <SetupDialog flow={page} dialog={page.dialog} />;
  return (
    <View className="gap-5">
      {page.accounts.map((account, index) => (
        <View key={account.id} className={index > 0 ? "mt-2" : ""}>
          <Account account={account} page={page} botName={bot.name} onOpenModel={onOpenModel} />
        </View>
      ))}
      {page.empty && (
        <View className="gap-2">
          <SettingsGroup onSheet>
            <SettingsRow label={page.empty.status} />
            {page.add && (
              <SettingsRow
                testID="chat-apps-add"
                accessibilityRole="button"
                label={page.add.label}
                onPress={page.add.start}
              />
            )}
            {nextStep(page.empty, page.busy)}
          </SettingsGroup>
          {page.empty.help && <HomeText>{page.empty.help}</HomeText>}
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

function AppMark({ app }: { readonly app: AccountBlock["app"] }) {
  const colors = useThemeColors();
  const glyph = CHAT_APP_GLYPHS[app];
  return (
    <Svg width={24} height={24} viewBox={glyph.viewBox}>
      {glyph.paths.map((path) => (
        <Path key={path} fillRule="evenodd" d={path} fill={colors.fg} />
      ))}
    </Svg>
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
  const { row, groups, editGroup, remove } = account;
  const colors = useThemeColors();
  return (
    <View className="gap-5">
      <View className="gap-2">
        <SettingsGroup onSheet>
          <SettingsRow
            leading={<AppMark app={account.app} />}
            label={account.label}
            sub={<Text className="text-body text-fg-muted">{account.handle}</Text>}
            value={
              <View className="flex-row items-center gap-1.5">
                {row.connected && <View className="size-1.5 rounded-full bg-status-done" />}
                <Text accessibilityLiveRegion="polite" className="text-body text-fg-muted">
                  {row.status}
                </Text>
              </View>
            }
          />
          {nextStep(row, page.busy)}
        </SettingsGroup>
        {row.help && <HomeText>{row.help}</HomeText>}
        {account.notice && <NoticeLine>{account.notice}</NoticeLine>}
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
                  disabled={!editGroup}
                  onPress={() => editGroup?.(group)}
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
          label={remove.label}
          destructive
          onPress={() => remove.start?.()}
        />
      </SettingsGroup>
    </View>
  );
}

/** The phone draws the setup of Lark with SIGO-1419. */
function LarkSetupElsewhere({ flow }: { readonly flow: ChatAppsPageState }) {
  if (!flow.setup) return null;
  return (
    <View className="px-1">
      <Text accessibilityRole="header" className="text-headline font-bold text-fg">
        {flow.setup.title}
      </Text>
      <Text className="mt-1 text-title text-fg-muted">
        Lark's console is easier on a computer. You can do this in Sigo there.
      </Text>
      <View className="mt-5">
        <Button full variant="ghost" onPress={flow.close}>
          Close
        </Button>
      </View>
    </View>
  );
}

function SetupDialog({
  flow,
  dialog,
}: {
  readonly flow: ChatAppsPageState;
  readonly dialog: NonNullable<ChatAppsPageState["dialog"]>;
}) {
  const { apps, field, url } = dialog;
  const colors = useThemeColors();
  async function paste() {
    if (!field) return;
    try {
      const value = await Clipboard.getStringAsync();
      if (value.trim()) field.edit(value);
      else Alert.alert("Nothing to paste", `Copy the ${field.label} first.`);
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
      {apps && (
        <View className="mt-4">
          <SettingsGroup onSheet>
            {apps.map((choice) => (
              <SettingsRow
                key={choice.app}
                testID={`chat-apps-choose-${choice.app}`}
                accessibilityRole="button"
                leading={<AppMark app={choice.app} />}
                label={choice.name}
                sub={<Text className="text-body text-fg-muted">{choice.detail}</Text>}
                chevron
                onPress={choice.choose}
              />
            ))}
          </SettingsGroup>
        </View>
      )}
      {field && (
        <>
          {field.guide && <GuideLink {...field.guide} />}
          <Text className="mt-5 text-label text-fg-muted">{field.label}</Text>
          <View className="mt-1 min-h-[56px] flex-row items-center gap-2 rounded-card bg-fill-faint px-3.5">
            <TextInput
              testID="chat-apps-token"
              accessibilityLabel={field.label}
              placeholder={field.placeholder}
              placeholderTextColor={colors.fgMuted}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              editable={!flow.busy}
              value={field.value}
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
            className={field.bad ? "mt-1 text-label text-danger" : "mt-1 text-label text-fg-muted"}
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
        {dialog.label && (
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
        )}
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

function GuideLink({ label, url }: { readonly label: string; readonly url: string }) {
  return (
    <Button variant="link" onPress={() => void openLink(url)}>
      {label}
    </Button>
  );
}

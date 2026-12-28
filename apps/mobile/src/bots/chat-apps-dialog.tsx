// One question of Chat apps on the phone (board IOSBotChatApps): which app, its credential, the access of a group, or removal.
import type { ChatAppsPageState } from "@sigo/chat-apps/headless";
import { Pressable, Text, View } from "react-native";

import { openLink } from "../platform/open-link.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Icon, QrCard, SettingsGroup, SettingsRow } from "../ui/index.ts";
import { AppMark, CredentialField, TextLink } from "./chat-apps-parts.tsx";

export function ChatAppsDialog({
  flow,
  dialog,
}: {
  readonly flow: ChatAppsPageState;
  readonly dialog: NonNullable<ChatAppsPageState["dialog"]>;
}) {
  const { apps, field, url } = dialog;
  const colors = useThemeColors();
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
          {field.guide && <TextLink {...field.guide} />}
          <View className="mt-4">
            <CredentialField
              label={field.label}
              placeholder={field.placeholder}
              value={field.value}
              onEdit={field.edit}
              secret
              disabled={flow.busy}
              testID="chat-apps-token"
            />
          </View>
          <Text
            accessibilityLiveRegion="polite"
            className={
              field.bad ? "mt-1.5 text-body text-danger" : "mt-1.5 text-body text-fg-muted"
            }
          >
            {field.help}
          </Text>
          {field.disclosure.map((text) => (
            <Text key={text} className="mt-1.5 text-body text-fg-muted">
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

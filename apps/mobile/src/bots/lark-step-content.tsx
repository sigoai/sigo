// What is open in each step of the setup of Lark on the phone (board IOSBotChatApps, decision 0226).
import type { LarkMark, LarkPairing, LarkStepBody, LarkTask } from "@sigo/chat-apps/headless";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon, QrCard, useCopy } from "../ui/index.ts";
import { copyText, CredentialField, Failure, HINT, TextLink } from "./chat-apps-parts.tsx";

export function LarkStepContent({
  body,
  busy,
}: {
  readonly body: LarkStepBody;
  readonly busy: boolean;
}) {
  switch (body.kind) {
    case "create":
      return <CreateStep body={body} />;
    case "connect":
      return <ConnectStep body={body} busy={busy} />;
    case "finish":
      return (
        <View className="mt-1">
          {body.cannot && (
            <Text accessibilityLiveRegion="polite" className={`mb-1 ${HINT}`}>
              {body.cannot}
            </Text>
          )}
          {body.tasks.map((task, index) => (
            <Task key={task.name} task={task} first={index === 0} />
          ))}
        </View>
      );
    case "pair":
      return <PairStep body={body} />;
  }
}

function CreateStep({ body }: { readonly body: Extract<LarkStepBody, { kind: "create" }> }) {
  const colors = useThemeColors();
  // It stays, so that the owner sees after the console what they did here.
  const [copied, setCopied] = useState(false);
  async function copy() {
    setCopied(
      await copyText(body.permissions, "the permissions", "Try again, or do this on a computer."),
    );
  }
  return (
    <View>
      <TextLink label="Open Lark Developer Console" url={body.console} />
      <Text className="text-title text-fg-muted">
        Create a custom app, turn on <Text className="font-medium text-fg">Bot</Text> in Add
        Features, and import these in Permissions &amp; Scopes:
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={copied ? "Copied permissions" : "Copy permissions"}
        onPress={() => void copy()}
        className="mt-2 min-h-[44px] flex-row items-center gap-2 self-start rounded-[16px] bg-fill-regular px-3.5 active:opacity-70"
      >
        <Icon
          accessible={false}
          name={copied ? "checkmark" : "copy-outline"}
          size={16}
          color={colors.fg}
        />
        <Text className="text-title font-medium text-fg">
          {copied ? "Copied" : "Copy permissions"}
        </Text>
      </Pressable>
      <Text className={`mt-1.5 ${HINT}`}>{body.note}</Text>
    </View>
  );
}

function ConnectStep({
  body,
  busy,
}: {
  readonly body: Extract<LarkStepBody, { kind: "connect" }>;
  readonly busy: boolean;
}) {
  return (
    <View className="mt-2 gap-2.5">
      <CredentialField
        label="App ID"
        placeholder="cli_..."
        value={body.appId}
        onEdit={body.editAppId}
        secret={false}
        disabled={busy}
        testID="lark-app-id"
      />
      <CredentialField
        label="App Secret"
        placeholder="Paste the App Secret"
        value={body.appSecret}
        onEdit={body.editAppSecret}
        secret
        disabled={busy}
        testID="lark-app-secret"
      />
      <Text
        accessibilityLiveRegion="polite"
        className={`-mt-1 text-body ${body.refused ? "text-danger" : "text-fg-muted"}`}
      >
        {body.help}
      </Text>
    </View>
  );
}

const TASK_STATES: Record<LarkMark, string> = {
  checked: "Checked",
  open: "Not done yet",
  unseen: "Sigo cannot check this",
};

function Task({ task, first }: { readonly task: LarkTask; readonly first: boolean }) {
  return (
    <View className={`flex-row gap-2.5 py-3 ${first ? "" : "border-t border-line-hair"}`}>
      <TaskMark mark={task.mark} />
      <View className="min-w-0 flex-1">
        <View className="flex-row gap-3">
          <Text
            accessibilityLabel={`${TASK_STATES[task.mark]}: ${task.name}`}
            className="min-w-0 flex-1 text-title text-fg"
          >
            {task.name}
          </Text>
          <View className="-my-[11px]">
            <TextLink
              label="Open"
              accessibilityLabel={`Open in Lark: ${task.name}`}
              url={task.url}
            />
          </View>
        </View>
        {task.names?.map((name) => (
          <CopyName key={name} name={name} />
        ))}
        <Text className={`mt-0.5 text-body ${task.bad ? "text-danger" : "text-fg-muted"}`}>
          {task.detail}
        </Text>
      </View>
    </View>
  );
}

/** The name beside it says the same in words. */
function TaskMark({ mark }: { readonly mark: LarkMark }) {
  const colors = useThemeColors();
  if (mark === "checked")
    return (
      <View className="mt-[3px]">
        <Icon accessible={false} name="checkmark" size={16} color={colors.statusDone} />
      </View>
    );
  return (
    <View accessible={false} className="mt-[3px]">
      <Svg width={16} height={16} viewBox="0 0 16 16" fill="none">
        <Circle
          cx={8}
          cy={8}
          r={5.5}
          stroke={colors.fgSubtle}
          strokeWidth={1.5}
          {...(mark === "unseen" && { strokeDasharray: "2.2 2.12" })}
        />
      </Svg>
    </View>
  );
}

function CopyName({ name }: { readonly name: string }) {
  const colors = useThemeColors();
  const { copy, isCopied, error } = useCopy();
  const copied = isCopied(name);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={copied ? `Copied ${name}` : `Copy ${name}`}
        onPress={() => copy(name)}
        className="min-h-[44px] flex-row items-center gap-1.5 self-start active:opacity-70"
      >
        <Text className="shrink font-mono text-label text-fg-muted">{name}</Text>
        <Icon
          accessible={false}
          name={copied ? "checkmark" : "copy-outline"}
          size={14}
          color={colors.fgMuted}
        />
      </Pressable>
      {error !== null && <Failure>Could not copy the name. Type it in Lark instead.</Failure>}
    </>
  );
}

function PairStep({ body: { ask, code, hint, scanOnPhone } }: { readonly body: LarkPairing }) {
  const colors = useThemeColors();
  const { copy, isCopied, error } = useCopy();
  const copied = code !== undefined && isCopied(code.digits);
  return (
    <View className="mt-2">
      <Text className="text-title text-fg-muted">{ask}</Text>
      <View className="mt-1.5 min-h-[44px] flex-row items-center gap-1">
        {code ? (
          <>
            {/* A new code takes the place of an old one, which a screen reader hears. */}
            <Text
              selectable
              testID="lark-code"
              accessibilityLiveRegion="polite"
              accessibilityLabel={`Pairing code ${code.shown}`}
              className="text-display-sm text-fg font-mono-medium"
            >
              {code.shown}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={copied ? "Copied the code" : "Copy the code"}
              onPress={() => copy(code.digits)}
              className="h-[44px] w-[44px] items-center justify-center active:opacity-70"
            >
              <Icon
                accessible={false}
                name={copied ? "checkmark" : "copy-outline"}
                size={16}
                color={colors.fg}
              />
            </Pressable>
          </>
        ) : (
          <Text
            accessibilityElementsHidden
            importantForAccessibility="no"
            className="text-display-sm text-fg-disabled font-mono-medium"
          >
            --- ---
          </Text>
        )}
      </View>
      {error !== null && <Failure>Could not copy the code. Type it in Lark instead.</Failure>}
      <Text className={`mt-1.5 ${HINT}`}>{hint}</Text>
      <View className="mt-3 flex-row items-center gap-4">
        {code ? (
          <QrCard testID="lark-qr" value={code.url} size="sm" />
        ) : (
          <View className="h-[108px] w-[108px] rounded-card bg-fill-faint" />
        )}
        <Text className={`min-w-0 flex-1 ${HINT}`}>{scanOnPhone}</Text>
      </View>
    </View>
  );
}

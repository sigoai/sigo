// Single-screen mobile Bot creation sheet (Decisions 0052 & 0053, DeskBotNew dialog).
// Renders only halftone avatar with change-avatar button, Name input, Runs on radiogroup
// derived from @sigo/cloud-environments/headless, Close button, and primary Create button.
import {
  DEFAULT_NEW_BOT_AVATAR,
  DEFAULT_NEW_BOT_NAME,
  buildNewBotCreateRequest,
  nextBotAvatar,
  type BotAvatar as BotAvatarModel,
  type BotRuntimeTarget,
  type CreateBotRequest,
} from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import {
  resolveNewBotCreateDisabledReason,
  resolveNewBotRuntimeChoice,
  type NewBotRuntimeChoice,
} from "@sigo/cloud-environments/headless";
import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import type { AccountComputer } from "../inbox/account-inbox-feed.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { BotAvatar, Button, Callout, Icon, Input } from "../ui/index.ts";

function initialAvatarForCount(count: number): BotAvatarModel {
  let avatar: BotAvatarModel = DEFAULT_NEW_BOT_AVATAR;
  for (let i = 0; i < count; i += 1) {
    avatar = nextBotAvatar(avatar);
  }
  return avatar;
}

export interface NewBotSheetDraftProps {
  readonly name: string;
  readonly avatar: BotAvatarModel;
  readonly runtime: BotRuntimeTarget;
  readonly onNameChange: (name: string) => void;
  readonly onSwapAvatar: () => void;
  readonly onRuntimeChange: (runtime: BotRuntimeTarget) => void;
}

export interface NewBotSheetViewProps {
  readonly draft: NewBotSheetDraftProps;
  readonly runtimeChoice: NewBotRuntimeChoice;
  readonly submit: {
    readonly enabled: boolean;
    readonly pending: boolean;
    readonly error?: string | null | undefined;
    readonly onSubmit: () => void;
  };
  readonly onClose: () => void;
  readonly onUpgrade?: (() => void) | undefined;
}

/**
 * Pure presentation of the simplified mobile New Bot sheet (Decisions 0052 & 0053, DeskBotNew).
 */
export function NewBotSheetView({
  draft,
  runtimeChoice,
  submit,
  onClose,
  onUpgrade,
}: NewBotSheetViewProps) {
  const colors = useThemeColors();
  const { local, cloud } = runtimeChoice;
  const selectedBg = colors.fillSelected ?? colors.accentDim;
  const error = submit.error ?? null;

  function selectCloud() {
    if (!cloud.locked) {
      draft.onRuntimeChange("cloud");
    }
  }

  return (
    <SafeAreaView className="flex-1 bg-surface-modal" testID="new-bot-modal">
      <View accessible={false} style={styles.grabberRow}>
        <View style={[styles.grabber, { backgroundColor: colors.fillStrong }]} />
      </View>

      <View style={styles.header}>
        <Text accessibilityRole="header" className="flex-1 text-title-lg font-semibold text-fg">
          New Bot
        </Text>
        <Pressable
          testID="new-bot-close"
          accessibilityRole="button"
          accessibilityLabel="Close"
          hitSlop={8}
          onPress={onClose}
          style={[styles.closeButton, { backgroundColor: colors.fillRegular }]}
        >
          <Icon accessible={false} name="close" size={14} color={colors.fgSubtle} />
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {error !== null && (
          <Callout tone="destructive" alert testID="new-bot-error">
            {error}
          </Callout>
        )}

        {/* Halftone avatar + Change avatar + Name */}
        <View className="flex-row items-center gap-3">
          <View style={styles.avatarWrap}>
            <BotAvatar seed={draft.avatar.seed} tone={draft.avatar.tone} size="lg" />
            <Pressable
              testID="new-bot-shuffle-avatar"
              accessibilityRole="button"
              accessibilityLabel="Change avatar"
              hitSlop={10}
              onPress={draft.onSwapAvatar}
              style={[
                styles.avatarSwapButton,
                {
                  backgroundColor: colors.surfaceFloat,
                  borderColor: colors.lineHair,
                },
              ]}
            >
              <Icon accessible={false} name="refresh" size={12} color={colors.fgMuted} />
            </Pressable>
          </View>
          <View className="min-w-0 flex-1 gap-1.5">
            <Text className="text-label text-fg-muted">Name</Text>
            <Input
              testID="new-bot-name-input"
              accessibilityLabel="Name"
              value={draft.name}
              onChangeText={draft.onNameChange}
              placeholder="Name your Bot"
              autoFocus
              returnKeyType="done"
              className="min-h-[40px] rounded-full bg-fill-regular px-4 text-body text-fg"
            />
          </View>
        </View>

        {/* Runs on radiogroup */}
        <View className="gap-2">
          <Text className="text-label text-fg-muted">Runs on</Text>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel="Runs on"
            testID="new-bot-runtime-section"
            className="gap-2.5"
          >
            <Pressable
              testID="new-bot-runtime-local"
              accessibilityRole="radio"
              accessibilityLabel={`${local.title}. ${local.description}. ${local.note}`}
              accessibilityState={{
                checked: draft.runtime === "local",
                selected: draft.runtime === "local",
              }}
              onPress={() => draft.onRuntimeChange("local")}
              style={[
                styles.runtimeCard,
                draft.runtime === "local"
                  ? [
                      styles.runtimeCardSelected,
                      { backgroundColor: selectedBg, borderColor: colors.accent },
                    ]
                  : [styles.runtimeCardUnselected, { backgroundColor: colors.fillRegular }],
              ]}
            >
              <View className="flex-row items-center gap-2">
                <Icon accessible={false} name="laptop-outline" size={16} color={colors.fg} />
                <Text className="flex-1 text-body font-semibold text-fg">{local.title}</Text>
              </View>
              <Text className="text-label text-fg-muted">{local.description}</Text>
              <Text testID="new-bot-runtime-local-note" className="text-label text-fg-subtle">
                {local.note}
              </Text>
            </Pressable>

            <View
              style={[
                styles.runtimeCard,
                draft.runtime === "cloud"
                  ? [
                      styles.runtimeCardSelected,
                      { backgroundColor: selectedBg, borderColor: colors.accent },
                    ]
                  : [styles.runtimeCardUnselected, { backgroundColor: colors.fillRegular }],
              ]}
            >
              <View className="flex-row items-center gap-2">
                <Pressable
                  testID="new-bot-runtime-cloud"
                  accessibilityRole="radio"
                  accessibilityLabel={`${cloud.title}. ${cloud.description}. ${cloud.note}`}
                  accessibilityState={{
                    checked: draft.runtime === "cloud",
                    selected: draft.runtime === "cloud",
                    disabled: cloud.locked,
                  }}
                  disabled={cloud.locked}
                  onPress={selectCloud}
                  className="flex-1 flex-row items-center gap-2"
                >
                  <Icon
                    accessible={false}
                    name="cloud-outline"
                    size={16}
                    color={cloud.locked ? colors.fgMuted : colors.fg}
                  />
                  <Text
                    className={`flex-1 text-body font-semibold ${
                      cloud.locked ? "text-fg-muted" : "text-fg"
                    }`}
                  >
                    {cloud.title}
                  </Text>
                </Pressable>
                {cloud.upgradeLabel !== undefined && (
                  <Pressable
                    testID="new-bot-upgrade-link"
                    accessibilityRole="button"
                    accessibilityLabel={cloud.upgradeLabel}
                    hitSlop={8}
                    onPress={() => {
                      onClose();
                      onUpgrade?.();
                    }}
                  >
                    <Text className="text-label font-medium text-accent">{cloud.upgradeLabel}</Text>
                  </Pressable>
                )}
              </View>
              <Pressable
                accessible={false}
                disabled={cloud.locked}
                onPress={selectCloud}
                className="gap-0.5"
              >
                <Text className="text-label text-fg-muted">{cloud.description}</Text>
                <Text
                  testID="new-bot-runtime-cloud-note"
                  className={`text-label ${
                    cloud.noteTone === "muted" ? "text-fg-muted" : "text-fg-subtle"
                  }`}
                >
                  {cloud.note}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </ScrollView>

      <View style={styles.footer}>
        <Button
          variant="accent"
          size="large"
          full
          testID="new-bot-submit"
          disabled={!submit.enabled}
          loading={submit.pending}
          onPress={submit.onSubmit}
        >
          {submit.pending ? "Creating…" : "Create"}
        </Button>
      </View>
    </SafeAreaView>
  );
}

/**
 * Connected single-screen mobile New Bot modal.
 * Delegates runtime defaults, copy, lock state, and validation to @sigo/cloud-environments/headless.
 */
export function NewBotModal({
  visible,
  computers,
  cloudUsage,
  existingCount,
  onClose,
  onUpgrade,
  onProvisionCloud,
  onCreate,
}: {
  readonly visible: boolean;
  readonly computers: readonly AccountComputer[];
  readonly cloudUsage?: CloudUsageSummary | undefined;
  readonly existingCount: number;
  readonly onClose: () => void;
  readonly onUpgrade?: (() => void) | undefined;
  readonly onProvisionCloud?: (() => Promise<string>) | undefined;
  readonly onCreate: (environmentId: string, request: CreateBotRequest) => Promise<void>;
}) {
  const cloudEnvIds = new Set((cloudUsage?.environments ?? []).map((env) => env.environmentId));
  const localComputers = computers.filter((item) => !cloudEnvIds.has(item.id));
  const onlineLocalComputers = localComputers.filter((item) => item.online);
  const selectedLocalComputer = onlineLocalComputers[0] ?? localComputers[0];

  const [name, setName] = useState(DEFAULT_NEW_BOT_NAME);
  const [avatar, setAvatar] = useState<BotAvatarModel>(() => initialAvatarForCount(existingCount));
  const [selectedRuntime, setSelectedRuntime] = useState<BotRuntimeTarget | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wasVisible, setWasVisible] = useState(visible);

  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setName(DEFAULT_NEW_BOT_NAME);
      setAvatar(initialAvatarForCount(existingCount));
      setSelectedRuntime(null);
      setError(null);
    }
  }

  const runtimeChoice = resolveNewBotRuntimeChoice({
    hasOnlineLocal: onlineLocalComputers.length > 0,
    ...(selectedLocalComputer !== undefined && { computerName: selectedLocalComputer.name }),
    cloudUsage,
  });

  const runtime: BotRuntimeTarget =
    selectedRuntime === "cloud" && runtimeChoice.cloud.locked
      ? runtimeChoice.defaultRuntime
      : (selectedRuntime ?? runtimeChoice.defaultRuntime);

  const targetLocalEnvId = selectedLocalComputer?.id ?? "";
  const disabledReason = resolveNewBotCreateDisabledReason({
    name,
    runtime,
    choice: runtimeChoice,
  });
  const canUseCloud =
    !runtimeChoice.cloud.locked &&
    Boolean((cloudUsage?.environments.length ?? 0) > 0 || onProvisionCloud);
  const canSubmit =
    !submitting &&
    disabledReason === undefined &&
    (runtime === "cloud" ? canUseCloud : Boolean(targetLocalEnvId));

  async function submit() {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      let targetEnvId = targetLocalEnvId;
      if (runtime === "cloud") {
        const existingCloudId = cloudUsage?.environments[0]?.environmentId;
        targetEnvId = existingCloudId ?? (onProvisionCloud ? await onProvisionCloud() : "");
      }
      if (!targetEnvId) {
        setError("No target computer is available right now.");
        return;
      }
      const request = buildNewBotCreateRequest({ name, avatar, runtime });
      await onCreate(targetEnvId, request);
      onClose();
    } catch {
      setError("Could not create Bot right now. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <NewBotSheetView
        draft={{
          name,
          avatar,
          runtime,
          onNameChange: setName,
          onSwapAvatar: () => setAvatar((current) => nextBotAvatar(current)),
          onRuntimeChange: setSelectedRuntime,
        }}
        runtimeChoice={runtimeChoice}
        submit={{
          enabled: canSubmit,
          pending: submitting,
          error,
          onSubmit: () => void submit(),
        }}
        onClose={onClose}
        onUpgrade={onUpgrade}
      />
    </Modal>
  );
}

const styles = StyleSheet.create({
  grabberRow: { alignItems: "center", paddingTop: 8, paddingBottom: 2 },
  grabber: { width: 36, height: 5, borderRadius: 999 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 8,
  },
  closeButton: {
    width: 30,
    height: 30,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  body: { gap: 20, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 24 },
  avatarWrap: { position: "relative", flexShrink: 0 },
  avatarSwapButton: {
    position: "absolute",
    right: -4,
    bottom: -4,
    width: 24,
    height: 24,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  runtimeCard: { gap: 3, borderRadius: 16 },
  runtimeCardSelected: { borderWidth: 2, paddingHorizontal: 14, paddingVertical: 12 },
  runtimeCardUnselected: { borderWidth: 0, paddingHorizontal: 16, paddingVertical: 14 },
  footer: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 20 },
});

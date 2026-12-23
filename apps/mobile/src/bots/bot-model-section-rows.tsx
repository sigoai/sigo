import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  findCuratedModel,
  getCredentialDisplayName,
  getModelProvider,
  getRecommendedModelId,
  type CodingPlanReadiness,
  type ModelAccessOverviewResponse,
  type ModelCredentialSummary,
  type ModelReadiness,
} from "@sigo/model-access/contract";
import {
  READINESS_DOT_CLASSES,
  describeBotModelCredentialStatus,
  readinessAction,
  readinessLabel,
  readinessTone,
} from "@sigo/model-access/headless";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { openLink } from "../platform/open-link.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Icon } from "../ui/index.ts";
import { ProviderMarkTile } from "./add-provider/index.ts";

export function ReadinessNote({
  readiness,
}: {
  readonly readiness: ModelReadiness | BotModelReadiness;
}) {
  return (
    <View className="flex-row items-center gap-1.5" testID={`readiness-${readiness.state}`}>
      <View
        className={`size-2 rounded-full ${READINESS_DOT_CLASSES[readinessTone(readiness.state)]}`}
      />
      <Text className="text-label text-fg-muted">{readinessLabel(readiness)}</Text>
    </View>
  );
}

export function RadioMark({ on }: { readonly on: boolean }) {
  return (
    <View
      style={botModelSectionStyles.radioOuter}
      className={`items-center justify-center rounded-full border-2 ${on ? "border-accent" : "border-line-control"}`}
    >
      {on && <View className="size-3 rounded-full bg-accent" />}
    </View>
  );
}

export function PlanFixButton({
  plan,
  onSignIn,
  signingIn,
}: {
  readonly plan: CodingPlanReadiness;
  readonly onSignIn: () => void;
  /** A sign-in terminal is being opened; a second tap would open another. */
  readonly signingIn: boolean;
}) {
  const fix = plan.readiness.fix;
  const label = readinessAction(fix);
  if (!label) return null;
  if (fix?.kind === "install") {
    return (
      <Button size="small" variant="secondary" onPress={() => void openLink(fix.guideUrl)}>
        {label}
      </Button>
    );
  }
  if (fix?.kind === "sign_in") {
    return (
      <Button size="small" variant="secondary" disabled={signingIn} onPress={onSignIn}>
        {label}
      </Button>
    );
  }
  return null;
}

export function BotModelCredentialRow({
  credential,
  overview,
  index,
  expanded,
  onToggleExpand,
  onCollapse,
  onSelectCredential,
  onReplaceCredential,
}: {
  readonly credential: ModelCredentialSummary;
  readonly overview: ModelAccessOverviewResponse;
  readonly index: number;
  readonly expanded: boolean;
  readonly onToggleExpand: () => void;
  readonly onCollapse: () => void;
  readonly onSelectCredential: (credential: ModelCredentialSummary, modelId?: string) => void;
  readonly onReplaceCredential: (credential: ModelCredentialSummary) => void;
}) {
  const colors = useThemeColors();
  const brain = overview.botModel?.brain;
  const on = brain?.credentialId === credential.id;
  const status = describeBotModelCredentialStatus(credential);
  const rejected = status.kind === "invalid_key";
  const outOfCredit = status.kind === "out_of_credit";
  const displayName = getCredentialDisplayName(credential);
  const providerDef = getModelProvider(credential.provider);
  const fallbackSlotModelId = overview.botModels?.find(
    (slot) => slot.brain.credentialId === credential.id && slot.brain.modelId.trim(),
  )?.brain.modelId;
  const activeModelId =
    (on ? brain?.modelId : undefined) ||
    getRecommendedModelId(credential.provider) ||
    fallbackSlotModelId ||
    "";
  const curatedModel = findCuratedModel(credential.provider, activeModelId);
  const activeModelLabel = curatedModel?.displayName ?? activeModelId;
  const showPicker = on && !rejected && providerDef.models.length > 0;
  const pickerOpen = showPicker && expanded;

  return (
    <View
      testID={`credential-row-${credential.id}`}
      style={
        index > 0
          ? {
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: colors.lineHair,
            }
          : undefined
      }
    >
      <View style={botModelSectionStyles.radioRow}>
        <Pressable
          accessibilityRole="radio"
          accessibilityLabel={displayName}
          accessibilityState={{ checked: on }}
          onPress={() => onSelectCredential(credential, activeModelId)}
          className="flex-1 flex-row items-center gap-3"
        >
          <RadioMark on={on} />
          <ProviderMarkTile markId={credential.provider} label={displayName} size="sm" decorative />
          <View className="min-w-0 flex-1">
            <Text className="text-title text-fg">{displayName}</Text>
            <View className="flex-row items-center gap-1.5">
              <View
                className={`size-2 shrink-0 rounded-full ${READINESS_DOT_CLASSES[status.tone]}`}
              />
              <Text numberOfLines={1} className="min-w-0 flex-1 text-label text-fg-muted">
                {status.text}
              </Text>
            </View>
          </View>
        </Pressable>
        {rejected ? (
          <Button
            size="small"
            variant="secondary"
            testID={`credential-replace-${credential.id}`}
            onPress={() => onReplaceCredential(credential)}
          >
            Replace key
          </Button>
        ) : outOfCredit && providerDef.usageUrl ? (
          <Button
            size="small"
            variant="secondary"
            testID={`credential-credit-${credential.id}`}
            onPress={() => {
              if (providerDef.usageUrl) void openLink(providerDef.usageUrl);
            }}
          >
            Add credit
          </Button>
        ) : null}
      </View>

      {showPicker && (
        <View style={botModelSectionStyles.pickerContainer} className="gap-1.5">
          <Pressable
            testID={`bot-model-picker-${credential.id}`}
            accessibilityRole="button"
            accessibilityLabel={`Model, ${activeModelLabel}`}
            accessibilityState={{ expanded: pickerOpen }}
            onPress={onToggleExpand}
            style={botModelSectionStyles.pickerPill}
            className="flex-row items-center gap-2 rounded-lg bg-fill-key px-3"
          >
            <Text className="text-body text-fg-muted">Model</Text>
            <Text
              numberOfLines={1}
              className="min-w-0 flex-1 text-right text-body font-medium text-fg"
            >
              {activeModelLabel}
            </Text>
            <Icon accessible={false} name="chevron-expand" size={12} color={colors.fgSubtle} />
          </Pressable>

          {pickerOpen && (
            <View
              testID={`bot-model-options-${credential.id}`}
              accessibilityRole="radiogroup"
              accessibilityLabel={`Model for ${displayName}`}
              className="overflow-hidden rounded-lg bg-fill-key"
            >
              {providerDef.models.map((model, modelIndex) => {
                const selected = model.id === activeModelId;
                return (
                  <Pressable
                    key={model.id}
                    testID={`bot-model-option-${model.id}`}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    onPress={() => {
                      onSelectCredential(credential, model.id);
                      onCollapse();
                    }}
                    style={[
                      botModelSectionStyles.modelOptionRow,
                      modelIndex > 0 && {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: colors.lineHair,
                      },
                    ]}
                  >
                    <View className="min-w-0 flex-1">
                      <Text className="text-body font-medium text-fg">
                        {model.displayName}
                        {model.recommended ? " · Recommended" : ""}
                      </Text>
                      <Text className="text-caption text-fg-muted">
                        {`${Math.round(model.contextWindow / 1000)}k context`}
                        {model.priceSummary ? ` · ${model.priceSummary}` : ""}
                      </Text>
                    </View>
                    {selected && (
                      <Icon accessible={false} name="checkmark" size={16} color={colors.accent} />
                    )}
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>
      )}
    </View>
  );
}

export const botModelSectionStyles = StyleSheet.create({
  radioOuter: {
    width: 22,
    height: 22,
    flexShrink: 0,
  },
  radioRow: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  pickerContainer: {
    marginLeft: 34,
    marginRight: 14,
    marginBottom: 10,
  },
  pickerPill: {
    minHeight: 40,
  },
  modelOptionRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  addProviderRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
  },
});

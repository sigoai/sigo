import {
  findCuratedModel,
  getCredentialDisplayName,
  getModelProvider,
  type CredentialBalanceResult,
  type ModelCredentialSummary,
  type ProviderProbeErrorCode,
} from "@sigo/model-access/contract";
import {
  READINESS_DOT_CLASSES,
  buildManageCredentialFacts,
  getProviderProbeErrorPresentation,
} from "@sigo/model-access/headless";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { openLink } from "../../platform/open-link.ts";
import { useThemeColors } from "../../platform/theme/useThemeColors.ts";
import { Icon, Spinner } from "../../ui/index.ts";
import { ProviderMarkTile } from "./provider-marks.tsx";

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

export interface AddProviderManageStepProps {
  readonly credential: ModelCredentialSummary;
  readonly computerName: string;
  readonly usedByBotNames: readonly string[];
  readonly balance?: CredentialBalanceResult | undefined;
  readonly balanceLoading?: boolean | undefined;
  readonly rechecking?: boolean | undefined;
  readonly recheckErrorCode?: ProviderProbeErrorCode | null | undefined;
  readonly now?: number | undefined;
  readonly onDisconnect: () => void;
  readonly onCheckAgain: () => void;
  readonly onReplaceKey: () => void;
}

/**
 * Step: `manage` — monochrome mark, fact list (Status, API key, Saved on, Sent only to, Used by,
 * and live Balance when supported), grouped action buttons (Check again, Check usage, Disconnect),
 * and full-width primary Replace key CTA (`IOSAddProvider.dc.html`, Decision 0132).
 */
export function AddProviderManageStep({
  credential,
  computerName,
  usedByBotNames,
  balance,
  balanceLoading = false,
  rechecking = false,
  recheckErrorCode = null,
  now,
  onDisconnect,
  onCheckAgain,
  onReplaceKey,
}: AddProviderManageStepProps) {
  const colors = useThemeColors();
  const providerDef = getModelProvider(credential.provider);
  const displayName = getCredentialDisplayName(credential);
  const usageUrl = providerDef.usageUrl;
  const usageHost = hostOf(usageUrl);

  // On iOS, Spending links live in the grouped action card (`Check usage on <host>`) per IOSAddProvider.dc.html.
  const facts = buildManageCredentialFacts({
    credential,
    computerName,
    usedByBotNames,
    balance,
    balanceLoading,
    now,
  }).filter((fact) => fact.label !== "Spending");

  const errorPresentation =
    recheckErrorCode !== null
      ? getProviderProbeErrorPresentation({
          errorCode: recheckErrorCode,
          providerId: credential.provider,
          modelDisplayName:
            credential.provider === "custom"
              ? "this model"
              : (findCuratedModel(credential.provider, providerDef.recommendedModel)?.displayName ??
                providerDef.recommendedModel),
          computerName,
          customDisplayName: credential.provider === "custom" ? displayName : undefined,
          customBaseUrl: credential.baseUrl,
        })
      : null;

  const errorColor = errorPresentation?.tone === "danger" ? colors.danger : colors.statusAttention;
  const errorTextClass =
    errorPresentation?.tone === "danger" ? "text-danger" : "text-status-attention";

  return (
    <View testID="add-provider-manage" className="flex-1 gap-3.5">
      <View className="items-center py-1">
        <ProviderMarkTile markId={credential.provider} label={displayName} size="lg" />
      </View>

      <View className="overflow-hidden rounded-grouped bg-surface-card">
        {facts.map((fact, index) => (
          <View
            key={fact.label}
            testID={`add-provider-fact-${fact.label.toLowerCase().replaceAll(" ", "-")}`}
            style={[
              styles.factRow,
              index > 0 && {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: colors.lineHair,
              },
            ]}
          >
            <Text className="shrink-0 text-title text-fg-muted">{fact.label}</Text>
            <View className="min-w-0 flex-1 flex-row items-center justify-end gap-1.5">
              {fact.dotTone && (
                <View
                  className={`size-2 shrink-0 rounded-full ${READINESS_DOT_CLASSES[fact.dotTone]}`}
                />
              )}
              <Text
                numberOfLines={1}
                className={
                  fact.mono ? "font-mono text-body text-fg" : "shrink text-right text-title text-fg"
                }
              >
                {fact.label === "Saved on" ? computerName : fact.value}
              </Text>
            </View>
          </View>
        ))}
      </View>

      <View className="overflow-hidden rounded-grouped bg-surface-card">
        <Pressable
          testID="add-provider-check-again"
          accessibilityRole="button"
          accessibilityLabel="Check again"
          accessibilityState={{ disabled: rechecking, busy: rechecking }}
          disabled={rechecking}
          onPress={onCheckAgain}
          style={[styles.actionRow, rechecking && styles.dimmed]}
        >
          {rechecking && <Spinner tone="neutral" />}
          <Text className="text-title text-accent underline">Check again</Text>
        </Pressable>

        {usageUrl && usageHost && (
          <Pressable
            testID="add-provider-check-usage"
            accessibilityRole="link"
            accessibilityLabel={`Check usage on ${usageHost}`}
            disabled={rechecking}
            onPress={() => void openLink(usageUrl)}
            style={[
              styles.actionRow,
              {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: colors.lineHair,
              },
              rechecking && styles.dimmed,
            ]}
          >
            <Text numberOfLines={1} className="text-title text-accent underline">
              {`Check usage on ${usageHost}`}
            </Text>
          </Pressable>
        )}

        <Pressable
          testID="add-provider-disconnect-trigger"
          accessibilityRole="button"
          accessibilityLabel="Disconnect"
          accessibilityState={{ disabled: rechecking }}
          disabled={rechecking}
          onPress={onDisconnect}
          style={[
            styles.actionRow,
            {
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: colors.lineHair,
            },
            rechecking && styles.dimmed,
          ]}
        >
          <Text className="text-title text-danger">Disconnect</Text>
        </Pressable>
      </View>

      {errorPresentation && (
        <View
          testID="add-provider-recheck-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          className="-mt-1 flex-row items-start gap-1.5 px-1"
        >
          <View style={styles.errorIconOffset}>
            <Icon accessible={false} name="alert-circle-outline" size={14} color={errorColor} />
          </View>
          <Text className="flex-1 text-label">
            <Text
              className={`font-semibold ${errorTextClass}`}
            >{`${errorPresentation.title}.`}</Text>{" "}
            <Text className="text-fg-muted">{errorPresentation.body}</Text>
          </Text>
        </View>
      )}

      <View className="flex-1" />

      <Pressable
        testID="add-provider-replace-trigger"
        accessibilityRole="button"
        accessibilityLabel="Replace key"
        accessibilityState={{ disabled: rechecking }}
        disabled={rechecking}
        onPress={onReplaceKey}
        style={[styles.primaryButton, rechecking && styles.dimmed]}
        className="w-full items-center justify-center rounded-full bg-accent"
      >
        <Text className="text-title font-semibold text-fg-on-accent">Replace key</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  factRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
  },
  actionRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
  },
  dimmed: {
    opacity: 0.6,
  },
  errorIconOffset: {
    marginTop: 2,
  },
  primaryButton: {
    height: 50,
    flexShrink: 0,
  },
});

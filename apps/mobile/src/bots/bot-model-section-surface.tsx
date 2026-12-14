import type { BotModelReadiness } from "@sigo/bots/contract";
import type {
  CliSubscriptionKind,
  ModelAccessOverviewResponse,
  ModelCredentialSummary,
  ModelReadiness,
} from "@sigo/model-access/contract";
import { readinessCheckedNote } from "@sigo/model-access/headless";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon } from "../ui/index.ts";
import {
  BotModelCredentialRow,
  PlanFixButton,
  RadioMark,
  ReadinessNote,
  botModelSectionStyles,
} from "./bot-model-section-rows.tsx";

export interface BotModelSectionSurfaceProps {
  readonly overview: ModelAccessOverviewResponse;
  readonly computerLabel: string;
  readonly readiness?: ModelReadiness | BotModelReadiness | undefined;
  readonly now: number;
  readonly signingIn?: boolean | undefined;
  readonly onSelectCodingPlan: (codingPlan: CliSubscriptionKind) => void;
  readonly onSignInCodingPlan: (codingPlan: CliSubscriptionKind) => void;
  readonly onSelectCredential: (credential: ModelCredentialSummary, modelId?: string) => void;
  readonly onReplaceCredential: (credential: ModelCredentialSummary) => void;
  readonly onAddProvider: () => void;
}

/**
 * Pure presentation surface of `IOSBotChat` `sheet=settings` Bot model section (ADR-0070, Decision 0132).
 * Single radio list of `Coding plans` + `API keys` with an inline curated `Model` picker under the
 * selected API key and an `Add provider` row at the bottom. Rendered live and in Mobile Gallery.
 */
export function BotModelSectionSurface({
  overview,
  computerLabel,
  readiness: readinessProp,
  now,
  signingIn = false,
  onSelectCodingPlan,
  onSignInCodingPlan,
  onSelectCredential,
  onReplaceCredential,
  onAddProvider,
}: BotModelSectionSurfaceProps) {
  const colors = useThemeColors();
  const [expandedCredentialId, setExpandedCredentialId] = useState<string | null>(null);

  const brain = overview.botModel?.brain;
  const readiness = readinessProp ?? overview.readiness;

  return (
    <View className="gap-2" testID="bot-model-section">
      <Text accessibilityRole="header" className="px-1 text-label font-semibold text-fg-subtle">
        Bot model
      </Text>

      {readiness?.state === "no_model" && (
        <Text className="px-1 text-label text-fg-muted">
          {`Nothing on ${computerLabel} can answer yet. Sign in to a coding plan, or add a provider with your API key.`}
        </Text>
      )}

      <View
        accessibilityRole="radiogroup"
        accessibilityLabel="Bot model"
        className="overflow-hidden rounded-card bg-surface-card"
      >
        <Text className="px-3.5 pt-2.5 text-caption font-semibold text-fg-subtle">
          Coding plans
        </Text>
        {overview.codingPlans.map((plan, index) => {
          const on = brain?.mode === "subscription_cli" && brain.cliKind === plan.codingPlan;
          return (
            <View
              key={plan.codingPlan}
              testID={`coding-plan-${plan.codingPlan}`}
              style={[
                botModelSectionStyles.radioRow,
                index > 0 && {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: colors.lineHair,
                },
              ]}
            >
              <Pressable
                accessibilityRole="radio"
                accessibilityLabel={plan.displayName}
                accessibilityState={{ checked: on }}
                onPress={() => onSelectCodingPlan(plan.codingPlan)}
                className="flex-1 flex-row items-center gap-3"
              >
                <RadioMark on={on} />
                <View className="min-w-0 flex-1">
                  <Text className="text-title text-fg">{plan.displayName}</Text>
                  <ReadinessNote readiness={plan.readiness} />
                </View>
              </Pressable>
              <PlanFixButton
                plan={plan}
                onSignIn={() => onSignInCodingPlan(plan.codingPlan)}
                signingIn={signingIn}
              />
            </View>
          );
        })}

        <View
          style={{
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: colors.lineHair,
          }}
        >
          <Text className="px-3.5 pt-2.5 text-caption font-semibold text-fg-subtle">API keys</Text>
        </View>

        {overview.credentials.map((credential, index) => (
          <BotModelCredentialRow
            key={credential.id}
            credential={credential}
            overview={overview}
            index={index}
            expanded={expandedCredentialId === credential.id}
            onToggleExpand={() =>
              setExpandedCredentialId((current) =>
                current === credential.id ? null : credential.id,
              )
            }
            onCollapse={() => setExpandedCredentialId(null)}
            onSelectCredential={onSelectCredential}
            onReplaceCredential={onReplaceCredential}
          />
        ))}

        <Pressable
          testID="bot-model-add-provider"
          accessibilityRole="button"
          accessibilityLabel="Add provider"
          onPress={onAddProvider}
          style={[
            botModelSectionStyles.addProviderRow,
            {
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: colors.lineHair,
            },
          ]}
        >
          <Icon accessible={false} name="add" size={18} color={colors.accent} />
          <Text className="text-title text-accent">Add provider</Text>
        </Pressable>
      </View>

      <Text className="px-1 text-label text-fg-subtle">
        {`Coding plans checked on ${computerLabel} ${readinessCheckedNote(readiness?.checkedAt ?? null, now)}. API keys stay on that computer. Routines use the same model.`}
      </Text>
    </View>
  );
}

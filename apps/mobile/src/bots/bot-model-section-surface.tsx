import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  getModelProvider,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type ModelAccessOverviewResponse,
  type ModelCredentialSummary,
  type ModelReadiness,
} from "@sigo/model-access/contract";
import {
  modelGroups,
  readinessAction,
  thinkingLevels,
  type ModelEntry,
} from "@sigo/model-access/headless";
import { View } from "react-native";

import { openLink } from "../platform/open-link.ts";
import { Button, SettingsGroup, SettingsRow } from "../ui/index.ts";
import { HomeText } from "./bot-home-parts.tsx";
import { ModelList, type ModelFix } from "./model-lists.tsx";

export interface BotModelSectionSurfaceProps {
  readonly overview: ModelAccessOverviewResponse;
  readonly computerLabel: string;
  readonly readiness?: ModelReadiness | BotModelReadiness | undefined;
  readonly signingIn?: boolean | undefined;
  readonly onSelectModel: (entry: ModelEntry) => void;
  readonly onOpenThinking: () => void;
  readonly onSignInCodingPlan: (codingPlan: CliSubscriptionKind) => void;
  readonly onReplaceCredential: (credential: ModelCredentialSummary) => void;
  readonly onAddProvider: () => void;
}

/**
 * `Model` of a Bot (IOSBotChat `model|modelPlan|modelProblem`, decisions 0132, 0225 and 0245): how long it thinks, every
 * plan and key with its models, and `Add provider\u2026`. A press on what cannot answer now leads to its fix.
 */
export function BotModelSectionSurface({
  overview,
  computerLabel,
  readiness,
  signingIn = false,
  onSelectModel,
  onOpenThinking,
  onSignInCodingPlan,
  onReplaceCredential,
  onAddProvider,
}: BotModelSectionSurfaceProps) {
  const brain = overview.botModel?.brain;
  const thinking = thinkingLevels(overview, brain);

  function planFix({ codingPlan, readiness: { fix } }: CodingPlanReadiness): ModelFix | undefined {
    const label = readinessAction(fix);
    if (!label) return undefined;
    if (fix?.kind === "install") return { label, onPress: () => void openLink(fix.guideUrl) };
    if (fix?.kind === "sign_in")
      return {
        label,
        // A sign-in terminal is being opened; a second tap would open another.
        onPress: () => {
          if (!signingIn) onSignInCodingPlan(codingPlan);
        },
      };
    return undefined;
  }

  return (
    <View className="gap-5" testID="bot-model-section">
      {(readiness ?? overview.readiness)?.state === "no_model" && (
        <HomeText>
          {`Nothing on ${computerLabel} can answer yet. Sign in to a plan, or add a provider with your API key.`}
        </HomeText>
      )}
      {thinking && (
        <SettingsGroup onSheet>
          <SettingsRow
            testID="bot-thinking-open"
            accessibilityRole="button"
            label="Thinking"
            value={thinking.valueName}
            chevron
            onPress={onOpenThinking}
          />
        </SettingsGroup>
      )}
      <ModelList
        groups={modelGroups(overview, brain)}
        computerLabel={computerLabel}
        // What is in use already is not sent again.
        onSelect={(entry) => {
          if (!entry.on) onSelectModel(entry);
        }}
        fixOf={({ plan, credential, ready }) => {
          if (plan) return planFix(plan);
          // Which model a custom endpoint runs is known only once a Bot uses it.
          return ready ? { onPress: onAddProvider } : keyFix(credential, onReplaceCredential);
        }}
      />
      <Button full variant="secondary" testID="bot-model-add-provider" onPress={onAddProvider}>
        {"Add provider\u2026"}
      </Button>
    </View>
  );
}

function keyFix(
  credential: ModelCredentialSummary,
  onReplace: (credential: ModelCredentialSummary) => void,
): ModelFix | undefined {
  if (credential.status === "invalid_key")
    return { label: "Replace key", onPress: () => onReplace(credential) };
  const { usageUrl } = getModelProvider(credential.provider);
  return credential.status === "out_of_credit" && usageUrl
    ? { label: "Add credit", onPress: () => void openLink(usageUrl) }
    : undefined;
}

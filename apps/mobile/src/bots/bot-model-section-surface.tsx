import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  getModelProvider,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type ModelAccessOverviewResponse,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ModelSlotTarget,
} from "@sigo/model-access/contract";
import { modelGroups, readinessAction, type ModelGroup } from "@sigo/model-access/headless";
import { Text, View } from "react-native";

import { openLink } from "../platform/open-link.ts";
import { Button, SettingsGroup, SettingsRow } from "../ui/index.ts";
import { HomeText } from "./bot-home-parts.tsx";
import { ModelMark, modelRows, stateLine, type ModelRow } from "./model-rows.tsx";

/** What a press leads to while it cannot answer. */
interface ModelFix {
  readonly label: string;
  readonly onPress: () => void;
}

export interface BotModelSectionSurfaceProps {
  readonly overview: ModelAccessOverviewResponse;
  readonly computerLabel: string;
  readonly readiness?: ModelReadiness | BotModelReadiness | undefined;
  /** The row whose answer the computer is saving. */
  readonly saving?: ModelRow | undefined;
  readonly signingIn?: boolean | undefined;
  readonly onChange: (brain: ModelSlotTarget, row: ModelRow) => void;
  readonly onSignInCodingPlan: (codingPlan: CliSubscriptionKind) => void;
  readonly onReplaceCredential: (credential: ModelCredentialSummary) => void;
  readonly onAddProvider: () => void;
}

const canAnswer = ({ ready, entries }: ModelGroup) => ready && entries.length > 0;

/**
 * `Model` of a Bot (IOSBotChat `model|modelPlan|modelSaving|modelProblem`, decisions 0132, 0225 and 0245): whose model it
 * is, which one and how long it thinks; then what cannot answer now with its fix, and `Add provider\u2026`.
 */
export function BotModelSectionSurface({
  overview,
  computerLabel,
  readiness,
  saving,
  signingIn = false,
  onChange,
  onSignInCodingPlan,
  onReplaceCredential,
  onAddProvider,
}: BotModelSectionSurfaceProps) {
  const brain = overview.botModel?.brain;
  const groups = modelGroups(overview, brain);
  const choices = groups.filter((group) => group.used || canAnswer(group));
  const rest = groups.filter((group) => !canAnswer(group));

  function fixOf({ plan, credential, ready }: ModelGroup): ModelFix | undefined {
    if (plan) return planFix(plan);
    // Which model a custom endpoint runs is known only once a Bot uses it.
    return ready
      ? { label: "Choose model", onPress: onAddProvider }
      : keyFix(credential, onReplaceCredential);
  }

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
      {choices.length > 0 && (
        <SettingsGroup onSheet>
          {modelRows({ groups: choices, overview, brain, saving, computerLabel, onChange })}
        </SettingsGroup>
      )}
      {rest.length > 0 && (
        <SettingsGroup onSheet>
          {rest.map((group) => {
            const { id, name, used } = group;
            const line = stateLine(group, computerLabel);
            const fix = fixOf(group);
            return (
              <SettingsRow
                key={id}
                testID={`model-fix-${id}`}
                leading={<ModelMark group={group} />}
                label={name}
                sub={
                  <Text className={`text-body ${used ? "text-danger" : "text-fg-muted"}`}>
                    {line}
                  </Text>
                }
                {...(fix && {
                  control: <FixLabel>{fix.label}</FixLabel>,
                  accessibilityRole: "button",
                  accessibilityLabel: `${name}. ${line}. ${fix.label}`,
                  onPress: fix.onPress,
                })}
              />
            );
          })}
        </SettingsGroup>
      )}
      <Button full variant="secondary" testID="bot-model-add-provider" onPress={onAddProvider}>
        {"Add provider\u2026"}
      </Button>
    </View>
  );
}

function FixLabel({ children }: { readonly children: string }) {
  return (
    <View className="min-h-[36px] justify-center rounded-full bg-fill-strong px-3.5">
      <Text className="text-body font-semibold text-fg">{children}</Text>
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

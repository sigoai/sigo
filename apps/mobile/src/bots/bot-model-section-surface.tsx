import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  getCredentialDisplayName,
  getModelProvider,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type ModelAccessOverviewResponse,
  type ModelCredentialSummary,
  type ModelReadiness,
} from "@sigo/model-access/contract";
import {
  botModelChoice,
  credentialTarget,
  keyLine,
  keyName,
  planLine,
  readinessAction,
} from "@sigo/model-access/headless";
import type { ReactNode } from "react";
import { Text, View } from "react-native";

import { openLink } from "../platform/open-link.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { AgentMark, Button, Icon, SettingsGroup, SettingsRow } from "../ui/index.ts";
import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";
import { ProviderMarkIcon } from "./add-provider/index.ts";
import { HomeSection, HomeText } from "./bot-home-parts.tsx";

export interface BotModelSectionSurfaceProps {
  readonly overview: ModelAccessOverviewResponse;
  readonly computerLabel: string;
  readonly readiness?: ModelReadiness | BotModelReadiness | undefined;
  readonly signingIn?: boolean | undefined;
  readonly onSelectCodingPlan: (codingPlan: CliSubscriptionKind) => void;
  readonly onSignInCodingPlan: (codingPlan: CliSubscriptionKind) => void;
  readonly onSelectCredential: (credential: ModelCredentialSummary, modelId?: string) => void;
  readonly onReplaceCredential: (credential: ModelCredentialSummary) => void;
  readonly onAddProvider: () => void;
}

interface Fix {
  readonly label: string;
  readonly onPress: () => void;
}

/**
 * `Model` of a Bot (IOSBotChat `model|modelProblem`, decisions 0132 and 0225): every plan and key in one list, the
 * models of the key in use under it, and `Add provider…`. A press on what cannot answer now leads to its fix.
 */
export function BotModelSectionSurface({
  overview,
  computerLabel,
  readiness,
  signingIn = false,
  onSelectCodingPlan,
  onSignInCodingPlan,
  onSelectCredential,
  onReplaceCredential,
  onAddProvider,
}: BotModelSectionSurfaceProps) {
  const brain = overview.botModel?.brain;
  const { plan: chosenPlan, credential: chosenKey } = botModelChoice(overview, computerLabel);
  const models = chosenKey?.status === "ok" ? getModelProvider(chosenKey.provider).models : [];

  function planFix({ codingPlan, readiness: { fix } }: CodingPlanReadiness): Fix | undefined {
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
      <View accessibilityRole="radiogroup" accessibilityLabel="Model">
        <SettingsGroup onSheet>
          {overview.codingPlans.map((plan) => {
            const { state, text } = planLine(plan, computerLabel);
            const ready = state === "ready";
            return modelRow({
              id: `coding-plan-${plan.codingPlan}`,
              mark: <AgentMark agent={plan.codingPlan} />,
              name: plan.displayName,
              line: ready ? "Your plan" : text,
              bad: !ready && plan === chosenPlan,
              on: plan === chosenPlan,
              fix: ready ? undefined : planFix(plan),
              onSelect: () => onSelectCodingPlan(plan.codingPlan),
            });
          })}
          {overview.credentials.map((credential) => {
            const { state, text } = keyLine(credential);
            const last4 = credential.keyLast4.trim();
            return modelRow({
              id: `credential-row-${credential.id}`,
              mark: (
                <View className="w-6 items-center">
                  <ProviderMarkIcon markId={credential.provider} size={20} />
                </View>
              ),
              name: keyName(credential, credentialTarget(credential, overview.botModels, brain)),
              line: state === "ok" ? `API key${last4 ? ` ••••${last4}` : ""}` : text,
              bad: state !== "ok" && credential === chosenKey,
              on: credential === chosenKey,
              fix: keyFix(credential, onReplaceCredential),
              onSelect: () => onSelectCredential(credential),
            });
          })}
        </SettingsGroup>
      </View>
      {chosenKey && models.length > 1 && (
        <HomeSection label={`Models of ${getCredentialDisplayName(chosenKey)}`}>
          <View accessibilityRole="radiogroup" testID={`bot-model-options-${chosenKey.id}`}>
            <SettingsGroup onSheet>
              {models.map((model) =>
                modelRow({
                  id: `bot-model-option-${model.id}`,
                  name: `${model.displayName}${model.recommended ? " · Recommended" : ""}`,
                  line: [`${Math.round(model.contextWindow / 1000)}k context`, model.priceSummary]
                    .filter(Boolean)
                    .join(" · "),
                  on: model.id === brain?.modelId,
                  onSelect: () => onSelectCredential(chosenKey, model.id),
                }),
              )}
            </SettingsGroup>
          </View>
        </HomeSection>
      )}
      <Button full variant="secondary" testID="bot-model-add-provider" onPress={onAddProvider}>
        {"Add provider\u2026"}
      </Button>
    </View>
  );
}

function keyFix(
  credential: ModelCredentialSummary,
  onReplace: (credential: ModelCredentialSummary) => void,
): Fix | undefined {
  if (credential.status === "invalid_key")
    return { label: "Replace key", onPress: () => onReplace(credential) };
  const { usageUrl } = getModelProvider(credential.provider);
  return credential.status === "out_of_credit" && usageUrl
    ? { label: "Add credit", onPress: () => void openLink(usageUrl) }
    : undefined;
}

/** A `SettingsRow` and no component of its own, so the group knows which row is its last. */
function modelRow({
  id,
  mark,
  name,
  line,
  bad = false,
  on,
  fix,
  onSelect,
}: {
  readonly id: string;
  readonly mark?: ReactNode;
  readonly name: string;
  readonly line: string;
  readonly bad?: boolean;
  readonly on: boolean;
  readonly fix?: Fix | undefined;
  readonly onSelect: () => void;
}) {
  return (
    <SettingsRow
      key={id}
      testID={id}
      accessibilityRole={fix ? "button" : "radio"}
      accessibilityLabel={[name, line, fix?.label].filter(Boolean).join(". ")}
      accessibilityState={fix ? { selected: on } : { checked: on }}
      {...(mark !== undefined && { leading: mark })}
      label={<ModelName on={on}>{name}</ModelName>}
      sub={<Text className={`text-body ${bad ? "text-danger" : "text-fg-muted"}`}>{line}</Text>}
      control={<ModelSign on={on} fix={fix?.label} />}
      onPress={() => {
        if (fix) fix.onPress();
        else if (!on) onSelect();
      }}
    />
  );
}

function ModelName({ on, children }: { readonly on: boolean; readonly children: string }) {
  const { strong } = useChatLook();
  return (
    <Text numberOfLines={1} className={`shrink text-title text-fg ${on ? strong : ""}`}>
      {children}
    </Text>
  );
}

/** What a press leads to while it cannot answer, else the check of the one in use. */
function ModelSign({ on, fix }: { readonly on: boolean; readonly fix: string | undefined }) {
  const colors = useThemeColors();
  if (fix !== undefined)
    return (
      <View className="min-h-[36px] justify-center rounded-full bg-fill-strong px-3.5">
        <Text className="text-body font-semibold text-fg">{fix}</Text>
      </View>
    );
  return on ? <Icon accessible={false} name="checkmark" size={20} color={colors.accent} /> : null;
}

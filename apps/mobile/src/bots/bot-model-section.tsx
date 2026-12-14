import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  CODING_PLAN_SETUP,
  codingPlanTarget,
  findCuratedModel,
  getCredentialDisplayName,
  getModelProvider,
  getRecommendedModelId,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type ListedModelProviderId,
  type ModelAccessOverviewResponse,
  type ModelCredentialSummary,
  type ModelReadiness,
} from "@sigo/model-access/contract";
import {
  READINESS_DOT_CLASSES,
  modelAccessOverviewQueryOptions,
  readinessAction,
  readinessCheckedNote,
  readinessLabel,
  readinessTone,
  useModelAccessMutations,
} from "@sigo/model-access/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Alert, Linking, Pressable, StyleSheet, Text, View } from "react-native";

import { createMobileBotTransport } from "../environment-api.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Icon, useSheet } from "../ui/index.ts";
import { AddProviderSheet, ProviderMarkTile } from "./add-provider/index.ts";
import { useDiscoveryRefreshOnMount, useRefetchOnReadinessPush } from "./use-discovery-refresh.ts";

const SHORT_DATE_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function formatShortDate(timestamp: number | null): string | null {
  if (timestamp === null || !Number.isFinite(timestamp) || timestamp <= 0) return null;
  const date = new Date(timestamp);
  const month = SHORT_DATE_MONTHS[date.getUTCMonth()];
  if (!month) return null;
  return `${month} ${date.getUTCDate()}`;
}

function isCredentialRejected(credential: ModelCredentialSummary): boolean {
  return credential.status === "invalid_key";
}

function isCredentialOutOfCredit(credential: ModelCredentialSummary): boolean {
  return credential.status === "out_of_credit";
}

function credentialLast4(credential: ModelCredentialSummary): string {
  return credential.keyLast4.trim();
}

function credentialStatusDisplay(credential: ModelCredentialSummary): {
  readonly toneClass: string;
  readonly text: string;
} {
  const last4 = credentialLast4(credential);
  const masked = last4 ? `••••${last4}` : "";
  if (isCredentialRejected(credential)) {
    return {
      toneClass: READINESS_DOT_CLASSES.danger,
      text: masked ? `Key rejected · ${masked}` : "Key rejected",
    };
  }
  if (isCredentialOutOfCredit(credential)) {
    return {
      toneClass: READINESS_DOT_CLASSES.attention,
      text: masked ? `Out of credit · ${masked}` : "Out of credit",
    };
  }
  const verifiedDate = formatShortDate(credential.checkedAt);
  const parts: string[] = [];
  if (masked) parts.push(`API key ${masked}`);
  if (verifiedDate) parts.push(`verified ${verifiedDate}`);
  return {
    toneClass: READINESS_DOT_CLASSES.done,
    text: parts.length > 0 ? parts.join(" · ") : "Ready",
  };
}

function ReadinessNote({ readiness }: { readonly readiness: ModelReadiness | BotModelReadiness }) {
  return (
    <View className="flex-row items-center gap-1.5" testID={`readiness-${readiness.state}`}>
      <View
        className={`size-2 rounded-full ${READINESS_DOT_CLASSES[readinessTone(readiness.state)]}`}
      />
      <Text className="text-label text-fg-muted">{readinessLabel(readiness)}</Text>
    </View>
  );
}

function RadioMark({ on }: { readonly on: boolean }) {
  return (
    <View
      style={styles.radioOuter}
      className={`items-center justify-center rounded-full border-2 ${on ? "border-accent" : "border-line-control"}`}
    >
      {on && <View className="size-3 rounded-full bg-accent" />}
    </View>
  );
}

function PlanFixButton({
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
      <Button size="small" variant="secondary" onPress={() => void Linking.openURL(fix.guideUrl)}>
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
                styles.radioRow,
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

        {overview.credentials.map((credential, index) => {
          const on = brain?.credentialId === credential.id;
          const rejected = isCredentialRejected(credential);
          const outOfCredit = isCredentialOutOfCredit(credential);
          const status = credentialStatusDisplay(credential);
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
          const pickerOpen = showPicker && expandedCredentialId === credential.id;

          return (
            <View
              key={credential.id}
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
              <View style={styles.radioRow}>
                <Pressable
                  accessibilityRole="radio"
                  accessibilityLabel={displayName}
                  accessibilityState={{ checked: on }}
                  onPress={() => onSelectCredential(credential, activeModelId)}
                  className="flex-1 flex-row items-center gap-3"
                >
                  <RadioMark on={on} />
                  <ProviderMarkTile
                    markId={credential.provider}
                    label={displayName}
                    size="sm"
                    decorative
                  />
                  <View className="min-w-0 flex-1">
                    <Text className="text-title text-fg">{displayName}</Text>
                    <View className="flex-row items-center gap-1.5">
                      <View className={`size-2 shrink-0 rounded-full ${status.toneClass}`} />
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
                      if (providerDef.usageUrl) void Linking.openURL(providerDef.usageUrl);
                    }}
                  >
                    Add credit
                  </Button>
                ) : null}
              </View>

              {showPicker && (
                <View style={styles.pickerContainer} className="gap-1.5">
                  <Pressable
                    testID={`bot-model-picker-${credential.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={`Model, ${activeModelLabel}`}
                    accessibilityState={{ expanded: pickerOpen }}
                    onPress={() =>
                      setExpandedCredentialId((current) =>
                        current === credential.id ? null : credential.id,
                      )
                    }
                    style={styles.pickerPill}
                    className="flex-row items-center gap-2 rounded-lg bg-fill-key px-3"
                  >
                    <Text className="text-body text-fg-muted">Model</Text>
                    <Text
                      numberOfLines={1}
                      className="min-w-0 flex-1 text-right text-body font-medium text-fg"
                    >
                      {activeModelLabel}
                    </Text>
                    <Icon
                      accessible={false}
                      name="chevron-expand"
                      size={12}
                      color={colors.fgSubtle}
                    />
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
                              setExpandedCredentialId(null);
                            }}
                            style={[
                              styles.modelOptionRow,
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
                              <Icon
                                accessible={false}
                                name="checkmark"
                                size={16}
                                color={colors.accent}
                              />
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
        })}

        <Pressable
          testID="bot-model-add-provider"
          accessibilityRole="button"
          accessibilityLabel="Add provider"
          onPress={onAddProvider}
          style={[
            styles.addProviderRow,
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

/**
 * `Bot model` section of mobile Bot settings (ADR-0057, ADR-0070, Decision 0132, IOSBotChat sheet=settings):
 * Single radio list of coding plans and connected API keys, inline curated model picker under the chosen
 * API key, and direct `Add provider` sheet entry. Opening it refreshes host runtime discovery.
 */
export function BotModelSection({
  service,
  environmentId,
  botId,
  botName,
  computerLabel,
  modelReadiness,
  onOpenTerminal,
}: {
  readonly service: URL;
  readonly environmentId: string;
  readonly botId: string;
  readonly botName?: string | undefined;
  readonly computerLabel: string;
  readonly modelReadiness?: BotModelReadiness | undefined;
  /** Shows a terminal of this computer in the terminal view, as Bot cards do. */
  readonly onOpenTerminal: (reference: TerminalReference, title?: string) => void;
}) {
  const connection = relayConnectionFor(service, environmentId);
  const transport = createMobileBotTransport(connection);
  const overviewQuery = useQuery(modelAccessOverviewQueryOptions(connection.id, transport, botId));
  const { updateSlots } = useModelAccessMutations(connection.id, transport);
  const signIn = useCodingPlanSignIn(service, environmentId, computerLabel, onOpenTerminal);
  const addProviderSheet = useSheet();
  const [addProviderTarget, setAddProviderTarget] = useState<{
    readonly providerId?: ListedModelProviderId | undefined;
    readonly replaceCredentialId?: string | undefined;
    readonly requestKey: number;
  }>({ requestKey: 0 });
  // Ticks the `Coding plans checked ... ago` footnote.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useDiscoveryRefreshOnMount(service, environmentId);
  useRefetchOnReadinessPush(modelReadiness, overviewQuery.refetch);

  const overview = overviewQuery.data;
  if (!overview) {
    return (
      <View className="gap-2" testID="bot-model-section">
        <Text className="px-1 text-label font-semibold text-fg-subtle">Bot model</Text>
        <Text className="rounded-card bg-surface-card p-3.5 text-label text-fg-subtle">
          {overviewQuery.isError ? "Could not load the Bot model." : "Loading the Bot model…"}
        </Text>
      </View>
    );
  }

  function selectCodingPlan(codingPlan: CliSubscriptionKind) {
    updateSlots.mutate({
      botId,
      brain: codingPlanTarget(codingPlan),
    });
  }

  function selectCredential(credential: ModelCredentialSummary, modelId?: string) {
    const fallbackSlotModelId = overview?.botModels?.find(
      (slot) => slot.brain.credentialId === credential.id && slot.brain.modelId.trim(),
    )?.brain.modelId;
    const chosenModelId =
      modelId || getRecommendedModelId(credential.provider) || fallbackSlotModelId || "";
    if (!chosenModelId) {
      openAddProvider();
      return;
    }
    updateSlots.mutate({
      botId,
      brain: {
        mode: credential.mode,
        provider: credential.provider,
        modelId: chosenModelId,
        credentialId: credential.id,
      },
    });
  }

  function openAddProvider() {
    setAddProviderTarget((current) => ({ requestKey: current.requestKey + 1 }));
    void addProviderSheet.present();
  }

  function openReplaceCredential(credential: ModelCredentialSummary) {
    const providerId = credential.provider;
    if (providerId === "custom") {
      openAddProvider();
      return;
    }
    setAddProviderTarget((current) => ({
      providerId,
      replaceCredentialId: credential.id,
      requestKey: current.requestKey + 1,
    }));
    void addProviderSheet.present();
  }

  return (
    <>
      <BotModelSectionSurface
        overview={overview}
        computerLabel={computerLabel}
        readiness={modelReadiness ?? overview.readiness}
        now={now}
        signingIn={signIn.pending}
        onSelectCodingPlan={selectCodingPlan}
        onSignInCodingPlan={(codingPlan) => signIn.start(codingPlan)}
        onSelectCredential={selectCredential}
        onReplaceCredential={openReplaceCredential}
        onAddProvider={openAddProvider}
      />
      <AddProviderSheet
        controller={addProviderSheet}
        service={service}
        environmentId={environmentId}
        computerName={computerLabel}
        botId={botId}
        botName={botName}
        codingPlans={overview.codingPlans}
        credentials={overview.credentials}
        botModels={overview.botModels}
        initialStep={addProviderTarget.replaceCredentialId ? "replace" : "list"}
        initialProviderId={addProviderTarget.providerId}
        initialCredentialId={addProviderTarget.replaceCredentialId}
        requestKey={addProviderTarget.requestKey}
        onOpenTerminal={onOpenTerminal}
      />
    </>
  );
}

/**
 * `Sign in` for a coding plan (decision 0122): a terminal on the Bot's computer runs the agent's own login command
 * and is shown in the terminal view; readiness turns `Ready` on its own when that terminal exits.
 */
export function useCodingPlanSignIn(
  service: URL,
  environmentId: string,
  computerLabel: string,
  onOpenTerminal: (reference: TerminalReference, title?: string) => void,
) {
  const connection = relayConnectionFor(service, environmentId);
  const { signIn } = useModelAccessMutations(connection.id, createMobileBotTransport(connection));
  return {
    pending: signIn.isPending,
    start(codingPlan: CliSubscriptionKind) {
      const { displayName } = CODING_PLAN_SETUP[codingPlan];
      signIn.mutate(codingPlan, {
        onSuccess: ({ terminal }) =>
          onOpenTerminal({ environmentId, ...terminal }, `Sign in to ${displayName}`),
        onError: () =>
          Alert.alert(
            `Could not sign in to ${displayName}`,
            `Could not open a terminal on ${computerLabel}. Try again.`,
          ),
      });
    },
  };
}

const styles = StyleSheet.create({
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

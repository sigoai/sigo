import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  brainAdapterForCliKind,
  CODING_PLAN_SETUP,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ModelReadinessState,
} from "@sigo/model-access/contract";
import {
  claimDiscoveryRefresh,
  modelAccessOverviewQueryOptions,
  readinessAction,
  readinessLabel,
  readinessTone,
  useModelAccessMutations,
  type ReadinessTone,
} from "@sigo/model-access/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Alert, AppState, Linking, Pressable, Text, View } from "react-native";

import { createMobileBotTransport } from "../environment-api.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { Button, Segmented } from "../ui/index.ts";

type BotModelType = "plan" | "byok_api" | "custom_https";

const TYPE_OPTIONS = [
  { value: "plan", label: "Coding plan" },
  { value: "byok_api", label: "API key" },
  { value: "custom_https", label: "Custom endpoint" },
] as const satisfies readonly { value: BotModelType; label: string }[];

const CODING_PLAN_MODEL_IDS: Readonly<Record<CliSubscriptionKind, string>> = {
  "claude-code": "claude-sonnet-4-5",
  codex: "gpt-5-codex",
  antigravity: "antigravity-pro",
};

const DOT_TONES: Readonly<Record<ReadinessTone, string>> = {
  done: "bg-status-done",
  attention: "bg-status-attention",
  absent: "border border-fg-subtle",
  danger: "bg-danger",
};

function typeOf(mode: string | undefined): BotModelType {
  return mode === "byok_api" || mode === "custom_https" ? mode : "plan";
}

function checkedNote(checkedAt: number | null, now: number): string {
  if (checkedAt === null) return "not checked yet";
  const minutes = Math.floor(Math.max(0, now - checkedAt) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.floor(minutes / 60)} h ago`;
}

function ReadinessNote({ readiness }: { readiness: ModelReadiness | BotModelReadiness }) {
  return (
    <View className="flex-row items-center gap-1.5" testID={`readiness-${readiness.state}`}>
      <View className={`size-2 rounded-full ${DOT_TONES[readinessTone(readiness.state)]}`} />
      <Text className="text-label text-fg-muted">{readinessLabel(readiness)}</Text>
    </View>
  );
}

function RadioMark({ on }: { on: boolean }) {
  return (
    <View
      className={`size-[22px] items-center justify-center rounded-full border-2 ${on ? "border-accent" : "border-line-control"}`}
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

function credentialState(credential: ModelCredentialSummary): ModelReadinessState {
  return credential.verifiedAt === null ? "credential_rejected" : "ready";
}

/**
 * `Bot model` section of mobile Bot settings (ADR-0057, decision 0119, IOSBotChat sheet=settings):
 * `Coding plan` / `API key` / `Custom endpoint`, each coding plan with its Model readiness and fix.
 * Opening it refreshes host runtime discovery on the Bot's computer.
 */
export function BotModelSection({
  service,
  environmentId,
  botId,
  computerLabel,
  modelReadiness,
  onOpenTerminal,
}: {
  readonly service: URL;
  readonly environmentId: string;
  readonly botId: string;
  readonly computerLabel: string;
  readonly modelReadiness?: BotModelReadiness | undefined;
  /** Shows a terminal of this computer in the terminal view, as Bot cards do. */
  readonly onOpenTerminal: (reference: TerminalReference, title?: string) => void;
}) {
  const connection = relayConnectionFor(service, environmentId);
  const transport = createMobileBotTransport(connection);
  const overviewQuery = useQuery(modelAccessOverviewQueryOptions(connection.id, transport, botId));
  const { detectClis, updateSlots } = useModelAccessMutations(connection.id, transport);
  const signIn = useCodingPlanSignIn(service, environmentId, computerLabel, onOpenTerminal);
  const [chosenType, setChosenType] = useState<BotModelType | undefined>(undefined);
  // Ticks the `Checked ... ago` footnote.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const { mutate: detect } = detectClis;
  useEffect(() => {
    detect();
  }, [detect]);

  const { refetch } = overviewQuery;
  const pushedFingerprint = modelReadiness ? JSON.stringify(modelReadiness) : "";
  useEffect(() => {
    if (pushedFingerprint) void refetch();
  }, [pushedFingerprint, refetch]);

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

  const brain = overview.botModel?.brain;
  const modelType = chosenType ?? typeOf(brain?.mode);
  const readiness = modelReadiness ?? overview.readiness;
  const credentials = overview.credentials.filter((item) => item.mode === modelType);

  function selectCodingPlan(codingPlan: CliSubscriptionKind) {
    updateSlots.mutate({
      botId,
      brain: {
        mode: "subscription_cli",
        provider: brainAdapterForCliKind(codingPlan),
        modelId: CODING_PLAN_MODEL_IDS[codingPlan],
        cliKind: codingPlan,
      },
    });
  }

  function selectCredential(credential: ModelCredentialSummary) {
    updateSlots.mutate({
      botId,
      brain: {
        mode: credential.mode,
        provider: credential.provider,
        modelId: credential.modelId,
        credentialId: credential.id,
      },
    });
  }

  return (
    <View className="gap-2" testID="bot-model-section">
      <Text accessibilityRole="header" className="px-1 text-label font-semibold text-fg-subtle">
        Bot model
      </Text>
      <Segmented
        options={TYPE_OPTIONS}
        value={modelType}
        onChange={setChosenType}
        small
        testID="bot-model-type"
      />
      {readiness?.state === "no_model" && modelType === "plan" && (
        <Text className="px-1 text-label text-fg-muted">
          No coding plan is ready on {computerLabel} yet. Sign in to one below, or use an API key.
        </Text>
      )}
      {modelType === "plan" ? (
        <View
          accessibilityRole="radiogroup"
          className="overflow-hidden rounded-card bg-surface-card"
        >
          {overview.codingPlans.map((plan, index) => {
            const on = brain?.mode === "subscription_cli" && brain.cliKind === plan.codingPlan;
            return (
              <View
                key={plan.codingPlan}
                testID={`coding-plan-${plan.codingPlan}`}
                className={`min-h-[60px] flex-row items-center gap-3 px-3.5 py-2 ${index > 0 ? "border-t border-line-hair" : ""}`}
              >
                <Pressable
                  accessibilityRole="radio"
                  accessibilityLabel={plan.displayName}
                  accessibilityState={{ checked: on }}
                  onPress={() => selectCodingPlan(plan.codingPlan)}
                  className="flex-1 flex-row items-center gap-3"
                >
                  <RadioMark on={on} />
                  <View className="min-w-0 flex-1">
                    <Text className="text-body text-fg">{plan.displayName}</Text>
                    <ReadinessNote readiness={plan.readiness} />
                  </View>
                </Pressable>
                <PlanFixButton
                  plan={plan}
                  onSignIn={() => signIn.start(plan.codingPlan)}
                  signingIn={signIn.pending}
                />
              </View>
            );
          })}
        </View>
      ) : credentials.length === 0 ? (
        <Text className="rounded-card bg-surface-card p-3.5 text-label text-fg-subtle">
          Add {modelType === "byok_api" ? "an API key" : "a custom endpoint"} in Sigo on a computer.
        </Text>
      ) : (
        <View
          accessibilityRole="radiogroup"
          className="overflow-hidden rounded-card bg-surface-card"
        >
          {credentials.map((credential, index) => {
            const on = brain?.credentialId === credential.id;
            const state = credentialState(credential);
            return (
              <Pressable
                key={credential.id}
                accessibilityRole="radio"
                accessibilityLabel={credential.label}
                accessibilityState={{ checked: on }}
                onPress={() => selectCredential(credential)}
                className={`min-h-[60px] flex-row items-center gap-3 px-3.5 py-2 ${index > 0 ? "border-t border-line-hair" : ""}`}
              >
                <RadioMark on={on} />
                <View className="min-w-0 flex-1">
                  <Text className="text-body text-fg">{credential.label}</Text>
                  <Text numberOfLines={1} className="font-mono text-caption text-fg-subtle">
                    {credential.modelId} · {credential.keyHint}
                  </Text>
                  <ReadinessNote
                    readiness={{
                      state,
                      fix: state === "ready" ? null : { kind: "replace_key" },
                      checkedAt: null,
                    }}
                  />
                </View>
              </Pressable>
            );
          })}
        </View>
      )}
      <Text className="px-1 text-label text-fg-subtle">
        Checked on {computerLabel} {checkedNote(readiness?.checkedAt ?? null, now)}. Routines use
        the same model.
      </Text>
    </View>
  );
}

/**
 * Refresh host runtime discovery when the app returns to the foreground while a Bot is open
 * (ADR-0057), at most once per `DISCOVERY_REFRESH_INTERVAL_MS`.
 */
export function useDiscoveryRefreshOnForeground(service: URL, environmentId: string): void {
  const connection = relayConnectionFor(service, environmentId);
  const { mutate } = useModelAccessMutations(
    connection.id,
    createMobileBotTransport(connection),
  ).detectClis;
  const key = connection.id;
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active" && claimDiscoveryRefresh(key)) mutate();
    });
    return () => subscription.remove();
  }, [key, mutate]);
}

/**
 * `Sign in` for a coding plan (decision 0119): a terminal on the Bot's computer runs the agent's own login command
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

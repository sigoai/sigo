// Mobile Models settings screen (IOSSettings > Models, aligned with DeskModels and @sigo/model-access/headless).
// Displays coding plans, BYOK / custom HTTPS credentials, and "What runs on what" for the selected online computer.
import {
  BYOK_PROVIDER_IDS,
  type ByokProviderId,
  type ModelAccessOverviewResponse,
  type ModelCredentialSummary,
} from "@sigo/model-access/contract";
import {
  READINESS_DOT_CLASSES,
  modelAccessOverviewQueryOptions,
  readinessLabel,
  readinessTone,
  useModelAccessMutations,
} from "@sigo/model-access/headless";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Alert, StyleSheet, Text, View } from "react-native";

import type { Computer } from "../account/use-computers.ts";
import { createMobileBotTransport } from "../environment-api.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, FormScrollView, Input, SettingsGroup, SettingsRow } from "../ui/index.ts";

const PROVIDER_LABELS: Record<ByokProviderId, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  openrouter: "OpenRouter",
  custom: "Custom HTTPS",
};

const DEFAULT_MODEL_BY_PROVIDER: Record<ByokProviderId, string> = {
  anthropic: "claude-sonnet-4-5",
  openai: "gpt-5",
  google: "gemini-2.5-pro",
  openrouter: "anthropic/claude-sonnet-4-5",
  custom: "",
};

const PROVIDER_OPTIONS = BYOK_PROVIDER_IDS.map((value) => ({
  value,
  label: PROVIDER_LABELS[value],
}));

/** Concise summary shown on the Settings > Account > Models row. */
export function summarizeModelsOverview(overview: ModelAccessOverviewResponse | undefined): string {
  if (!overview) return "Sigo free model";
  const workingCredential = overview.credentials.find((item) => item.verifiedAt !== null);
  if (workingCredential) return PROVIDER_LABELS[workingCredential.provider];
  const anyCredential = overview.credentials[0];
  if (anyCredential) return `${PROVIDER_LABELS[anyCredential.provider]} · check key`;
  const readyPlan = overview.codingPlans.find((plan) => plan.readiness.state === "ready");
  if (readyPlan) return readyPlan.displayName;
  return "Sigo free model";
}

/** Queries the first online computer's model overview so Settings can display the active model source. */
export function useAccountModelsSummary(
  service: URL,
  computers: readonly Computer[] | undefined,
): string {
  const online = computers?.find((computer) => computer.online);
  const connection = online ? relayConnectionFor(service, online.id) : undefined;
  const transport = connection ? createMobileBotTransport(connection) : undefined;
  const base =
    connection && transport
      ? modelAccessOverviewQueryOptions(connection.id, transport, undefined, true)
      : undefined;
  const query = useQuery<ModelAccessOverviewResponse>({
    queryKey: base ? base.queryKey : (["mobile", "models", "offline"] as const),
    queryFn: base?.queryFn ?? skipToken,
    staleTime: base?.staleTime ?? 10_000,
  });
  return summarizeModelsOverview(query.data);
}

function ReadinessDot({ state }: { readonly state: Parameters<typeof readinessTone>[0] }) {
  return (
    <View className="w-[30px] items-center justify-center">
      <View className={`size-2.5 rounded-full ${READINESS_DOT_CLASSES[readinessTone(state)]}`} />
    </View>
  );
}

function AddCredentialForm({
  onSubmit,
  onCancel,
  saving,
  error,
}: {
  readonly onSubmit: (input: {
    readonly provider: ByokProviderId;
    readonly label: string;
    readonly modelId: string;
    readonly apiKey: string;
    readonly baseUrl?: string;
  }) => Promise<void>;
  readonly onCancel: () => void;
  readonly saving: boolean;
  readonly error: string | undefined;
}) {
  const [provider, setProvider] = useState<ByokProviderId>("anthropic");
  const [label, setLabel] = useState("Anthropic");
  const [modelId, setModelId] = useState(DEFAULT_MODEL_BY_PROVIDER.anthropic);
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");

  function handleProviderChange(next: ByokProviderId) {
    setProvider(next);
    setLabel(PROVIDER_LABELS[next]);
    setModelId(DEFAULT_MODEL_BY_PROVIDER[next]);
  }

  const canSave =
    label.trim().length > 0 &&
    modelId.trim().length > 0 &&
    apiKey.trim().length > 0 &&
    (provider !== "custom" || baseUrl.trim().length > 0);

  return (
    <View testID="models-add-key-form" className="gap-3 px-4 py-3">
      <SettingsRow
        label="Provider"
        menu={{
          title: "Model provider",
          options: PROVIDER_OPTIONS,
          value: provider,
          onSelect: handleProviderChange,
          testID: "models-provider-picker",
        }}
        last
      />
      <View className="gap-1">
        <Text className="text-label font-medium text-fg-muted">Label</Text>
        <Input
          accessibilityLabel="Label"
          value={label}
          onChangeText={setLabel}
          placeholder="Anthropic"
          className="rounded-lg border border-line-input bg-surface-canvas px-3 py-2.5 text-body text-fg"
          testID="models-label-input"
        />
      </View>
      <View className="gap-1">
        <Text className="text-label font-medium text-fg-muted">Model ID</Text>
        <Input
          accessibilityLabel="Model ID"
          value={modelId}
          onChangeText={setModelId}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="claude-sonnet-4-5"
          className="rounded-lg border border-line-input bg-surface-canvas px-3 py-2.5 font-mono text-body text-fg"
          testID="models-model-id-input"
        />
      </View>
      {provider === "custom" && (
        <View className="gap-1">
          <Text className="text-label font-medium text-fg-muted">Base URL</Text>
          <Input
            accessibilityLabel="Base URL"
            value={baseUrl}
            onChangeText={setBaseUrl}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder="https://api.example.com/v1"
            className="rounded-lg border border-line-input bg-surface-canvas px-3 py-2.5 font-mono text-body text-fg"
            testID="models-base-url-input"
          />
        </View>
      )}
      <View className="gap-1">
        <Text className="text-label font-medium text-fg-muted">API key</Text>
        <Input
          accessibilityLabel="API key"
          value={apiKey}
          onChangeText={setApiKey}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
          placeholder="sk-..."
          className="rounded-lg border border-line-input bg-surface-canvas px-3 py-2.5 font-mono text-body text-fg"
          testID="models-api-key-input"
        />
      </View>
      {error && (
        <Callout tone="destructive" alert testID="models-save-error">
          {error}
        </Callout>
      )}
      <View className="flex-row gap-2.5 pt-1">
        <View className="flex-1">
          <Button variant="secondary" full onPress={onCancel} disabled={saving}>
            Cancel
          </Button>
        </View>
        <View className="flex-1">
          <Button
            variant="accent"
            full
            loading={saving}
            disabled={!canSave}
            testID="models-save-key"
            onPress={() =>
              void onSubmit({
                provider,
                label: label.trim(),
                modelId: modelId.trim(),
                apiKey: apiKey.trim(),
                ...(provider === "custom" && { baseUrl: baseUrl.trim() }),
              })
            }
          >
            Save key
          </Button>
        </View>
      </View>
    </View>
  );
}

function ComputerModelsContent({
  service,
  computer,
}: {
  readonly service: URL;
  readonly computer: Computer;
}) {
  const colors = useThemeColors();
  const connection = relayConnectionFor(service, computer.id);
  const transport = createMobileBotTransport(connection);
  const overviewQuery = useQuery(
    modelAccessOverviewQueryOptions(connection.id, transport, undefined, true),
  );
  const { detectClis, upsertCredential, deleteCredential } = useModelAccessMutations(
    connection.id,
    transport,
  );
  const [addingKey, setAddingKey] = useState(false);
  const [saveError, setSaveError] = useState<string>();

  const overview = overviewQuery.data;
  const activeSummary = summarizeModelsOverview(overview);
  const hasOwnModel =
    (overview?.credentials.some((item) => item.verifiedAt !== null) ?? false) ||
    (overview?.codingPlans.some((plan) => plan.readiness.state === "ready") ?? false);

  function confirmDelete(credential: ModelCredentialSummary) {
    Alert.alert(
      `Remove ${credential.label}?`,
      "Bots using this key on this computer will pause until another model is selected.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: () => deleteCredential.mutate(credential.id),
        },
      ],
    );
  }

  async function handleSaveKey(input: {
    readonly provider: ByokProviderId;
    readonly label: string;
    readonly modelId: string;
    readonly apiKey: string;
    readonly baseUrl?: string;
  }) {
    setSaveError(undefined);
    try {
      await upsertCredential.mutateAsync({
        label: input.label,
        provider: input.provider,
        mode: input.provider === "custom" ? "custom_https" : "byok_api",
        apiKey: input.apiKey,
        modelId: input.modelId,
        ...(input.baseUrl !== undefined && { baseUrl: input.baseUrl }),
      });
      setAddingKey(false);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not save API key.");
    }
  }

  if (overviewQuery.isPending && !overview) {
    return (
      <SettingsGroup caption="Models">
        <SettingsRow label={`Loading models on ${computer.name}…`} />
      </SettingsGroup>
    );
  }

  if (overviewQuery.isError && !overview) {
    return (
      <Callout
        tone="destructive"
        alert
        action={{ label: "Retry", onPress: () => void overviewQuery.refetch() }}
        testID="models-load-error"
      >
        {`Could not load model settings from ${computer.name}.`}
      </Callout>
    );
  }

  return (
    <>
      <SettingsGroup
        caption="Coding plans"
        footer={`Detected locally on ${computer.name}. Sigo runs coding agents with subscriptions you already pay for.`}
      >
        {overview?.codingPlans.map((plan) => (
          <SettingsRow
            key={plan.codingPlan}
            label={plan.displayName}
            sub={readinessLabel(plan.readiness)}
            leading={<ReadinessDot state={plan.readiness.state} />}
            testID={`models-plan-${plan.codingPlan}`}
          />
        ))}
        <SettingsRow
          label={detectClis.isPending ? "Checking coding plans…" : "Check coding plans now"}
          onPress={() => {
            if (!detectClis.isPending) detectClis.mutate();
          }}
          accessibilityRole="button"
          testID="models-detect-clis"
        />
      </SettingsGroup>

      <SettingsGroup
        caption="Your own key"
        footer="Anthropic, OpenAI, Google, OpenRouter, or custom HTTPS. Stored encrypted on this computer; your provider bills you directly."
      >
        {overview?.credentials.map((credential) => {
          const verified = credential.verifiedAt !== null;
          return (
            <SettingsRow
              key={credential.id}
              label={credential.label}
              sub={`${credential.modelId} · ${credential.keyHint}`}
              leading={<ReadinessDot state={verified ? "ready" : "credential_rejected"} />}
              value={
                <Text
                  className="text-label font-medium"
                  style={{ color: verified ? colors.fgMuted : colors.statusAttention }}
                >
                  {verified ? "Working" : "Rejected"}
                </Text>
              }
              onPress={() => confirmDelete(credential)}
              accessibilityRole="button"
              accessibilityLabel={`${credential.label}, ${verified ? "Working" : "Rejected"}, tap to remove`}
              testID={`models-credential-${credential.id}`}
            />
          );
        })}
        {addingKey ? (
          <AddCredentialForm
            onSubmit={handleSaveKey}
            onCancel={() => {
              setAddingKey(false);
              setSaveError(undefined);
            }}
            saving={upsertCredential.isPending}
            error={saveError}
          />
        ) : (
          <SettingsRow
            label="Add API key"
            chevron
            onPress={() => setAddingKey(true)}
            accessibilityRole="button"
            testID="models-add-key"
          />
        )}
      </SettingsGroup>

      <SettingsGroup caption="What runs on what">
        <SettingsRow
          label="Chat with your Bots"
          sub="Includes Bots working in your Workspaces"
          value={activeSummary}
        />
        <SettingsRow
          label="Routines"
          sub="Bots that run on a schedule or trigger"
          value={hasOwnModel ? activeSummary : "Needs your own model"}
        />
        <SettingsRow
          label="Titles and summaries"
          sub="Small background chores"
          value="Sigo free model"
        />
      </SettingsGroup>
    </>
  );
}

export function ModelsScreen({
  service,
  computers,
  scrollProps,
}: {
  readonly service: URL;
  readonly computers: readonly Computer[] | undefined;
  readonly scrollProps?: Record<string, unknown>;
}) {
  const onlineComputers = (computers ?? []).filter((computer) => computer.online);
  const [selectedId, setSelectedId] = useState<string | undefined>(onlineComputers[0]?.id);
  const activeComputer =
    onlineComputers.find((computer) => computer.id === selectedId) ?? onlineComputers[0];

  return (
    <FormScrollView
      testID="settings-models"
      style={styles.screen}
      className="bg-surface-grouped"
      contentContainerClassName="px-4 py-4 gap-5"
      {...scrollProps}
    >
      <Text className="px-1 text-body text-fg-muted">
        Models aren&apos;t part of your plan: Sigo doesn&apos;t sell model usage. Start on
        Sigo&apos;s free model, or connect your own and your provider bills you directly.
      </Text>

      {onlineComputers.length > 1 && activeComputer && (
        <SettingsGroup caption="Computer">
          <SettingsRow
            label="Manage models on"
            menu={{
              title: "Choose computer",
              options: onlineComputers.map((computer) => ({
                value: computer.id,
                label: computer.name,
              })),
              value: activeComputer.id,
              onSelect: setSelectedId,
              testID: "models-computer-picker",
            }}
          />
        </SettingsGroup>
      )}

      {activeComputer ? (
        <ComputerModelsContent service={service} computer={activeComputer} />
      ) : (
        <>
          <Callout tone="neutral" testID="models-no-computer">
            No computer is online. Bring a computer online to inspect coding plans or manage API
            keys.
          </Callout>
          <SettingsGroup caption="What runs on what">
            <SettingsRow
              label="Chat with your Bots"
              sub="Includes Bots working in your Workspaces"
              value="Sigo free model"
            />
            <SettingsRow
              label="Routines"
              sub="Bots that run on a schedule or trigger"
              value="Needs your own model"
            />
            <SettingsRow
              label="Titles and summaries"
              sub="Small background chores"
              value="Sigo free model"
            />
          </SettingsGroup>
        </>
      )}
    </FormScrollView>
  );
}

const styles = StyleSheet.create({ screen: { flex: 1 } });

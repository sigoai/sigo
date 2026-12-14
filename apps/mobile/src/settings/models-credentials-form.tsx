// Mobile Models settings: BYOK provider labels and the add-credential form.
import { BYOK_PROVIDER_IDS, type ByokProviderId } from "@sigo/model-access/contract";
import { useState } from "react";
import { Text, View } from "react-native";

import { Button, Callout, Input, SettingsRow } from "../ui/index.ts";

export const PROVIDER_LABELS: Record<ByokProviderId, string> = {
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

export function AddCredentialForm({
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

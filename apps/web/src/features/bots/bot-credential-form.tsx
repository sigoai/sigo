import {
  BYOK_PROVIDER_IDS,
  byokProviderIdSchema,
  type ByokProviderId,
  type ModelAccessMode,
  type ModelCredentialSummary,
  type UpsertModelCredentialRequest,
} from "@sigo/model-access/contract";
import { useState } from "react";

import { Button, cn, INSET_GROUP_CLASS } from "../../ui/index.ts";

export type CredentialMode = Extract<ModelAccessMode, "byok_api" | "custom_https">;

export const PROVIDER_LABELS: Readonly<Record<ByokProviderId, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  openrouter: "OpenRouter",
  custom: "Custom endpoint",
};

const DEFAULT_MODEL_BY_PROVIDER: Readonly<Record<ByokProviderId, string>> = {
  anthropic: "claude-sonnet-4-5",
  openai: "gpt-4o",
  google: "gemini-2.5-pro",
  openrouter: "anthropic/claude-sonnet-4-5",
  custom: "gpt-4o-mini",
};

const FIELD =
  "h-8 rounded-capsule border-0 bg-fill-regular px-3 text-caption text-fg outline-none placeholder:text-fg-subtle focus-visible:ring-2 focus-visible:ring-line-focus";

/**
 * Add a provider (an API key, or `Custom endpoint` for an HTTPS endpoint) or replace a saved key for
 * the Bot model section. Host daemon verifies it (HTTPS, SSRF guard, and tool-call probe for
 * endpoints) before saving.
 */
export function BotCredentialForm({
  replacing,
  saving,
  error,
  onCancel,
  onSave,
}: {
  /** The saved credential whose key is being replaced, if any. */
  replacing?: ModelCredentialSummary | undefined;
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: (request: UpsertModelCredentialRequest) => void;
}) {
  const initialProvider: ByokProviderId = replacing?.provider ?? "anthropic";
  const [provider, setProvider] = useState<ByokProviderId>(initialProvider);
  const mode: CredentialMode =
    replacing?.mode === "custom_https" || provider === "custom" ? "custom_https" : "byok_api";
  const [label, setLabel] = useState(replacing?.label ?? "");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(replacing?.baseUrl ?? "");
  const [modelId, setModelId] = useState(
    replacing?.modelId ?? DEFAULT_MODEL_BY_PROVIDER[initialProvider],
  );
  const [localError, setLocalError] = useState<string | null>(null);

  function submit() {
    const trimmedKey = apiKey.trim();
    const trimmedModel = modelId.trim();
    const trimmedUrl = baseUrl.trim();
    if (!trimmedKey || !trimmedModel) {
      setLocalError("API key and model ID are required.");
      return;
    }
    if (mode === "custom_https" && !trimmedUrl) {
      setLocalError("The endpoint URL is required.");
      return;
    }
    setLocalError(null);
    onSave({
      ...(replacing !== undefined && { id: replacing.id }),
      label: label.trim() || `${PROVIDER_LABELS[provider]} key`,
      provider,
      mode,
      apiKey: trimmedKey,
      ...(trimmedUrl ? { baseUrl: trimmedUrl } : {}),
      modelId: trimmedModel,
    });
  }

  const shownError = localError ?? error;
  return (
    <div
      data-slot="add-credential-form"
      className={cn(INSET_GROUP_CLASS, "flex flex-col gap-2 p-3")}
    >
      {!replacing && (
        <label className="flex flex-col gap-1">
          <span className="text-caption text-fg-muted">Provider</span>
          <select
            aria-label="Provider"
            value={provider}
            onChange={(event) => {
              const parsed = byokProviderIdSchema.safeParse(event.target.value);
              if (!parsed.success) return;
              setProvider(parsed.data);
              setModelId(DEFAULT_MODEL_BY_PROVIDER[parsed.data]);
            }}
            className={FIELD}
          >
            {BYOK_PROVIDER_IDS.map((id) => (
              <option key={id} value={id}>
                {PROVIDER_LABELS[id]}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="flex flex-col gap-1">
        <span className="text-caption text-fg-muted">Label</span>
        <input
          type="text"
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          placeholder="Work key"
          className={FIELD}
        />
      </label>
      {mode === "custom_https" && (
        <label className="flex flex-col gap-1">
          <span className="text-caption text-fg-muted">Endpoint URL</span>
          <input
            type="url"
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder="https://api.example.com/v1"
            className={`${FIELD} font-mono`}
          />
        </label>
      )}
      <label className="flex flex-col gap-1">
        <span className="text-caption text-fg-muted">Model ID</span>
        <input
          type="text"
          value={modelId}
          onChange={(event) => setModelId(event.target.value)}
          placeholder="claude-sonnet-4-5"
          className={`${FIELD} font-mono`}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-caption text-fg-muted">API key</span>
        <input
          type="password"
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder="sk-..."
          autoComplete="off"
          className={`${FIELD} font-mono`}
        />
      </label>
      {shownError && (
        <p role="alert" data-slot="credential-form-error" className="m-0 text-caption text-danger">
          {shownError}
        </p>
      )}
      <div className="flex justify-end gap-1.5 pt-1">
        <Button type="button" size="small" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" size="small" variant="accent" disabled={saving} onClick={submit}>
          {saving ? "Verifying…" : replacing ? "Replace key" : "Verify & save"}
        </Button>
      </div>
    </div>
  );
}

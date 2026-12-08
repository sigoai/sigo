import {
  BYOK_PROVIDER_IDS,
  CLI_SUBSCRIPTION_KINDS,
  brainAdapterForCliKind,
  type ByokProviderId,
  type CliSubscriptionKind,
  type ModelAccessMode,
  type ModelSlotTarget,
} from "@sigo/model-access/contract";
import { summarizeExhaustedQuotaWindows } from "@sigo/model-access/headless";
import { AlertTriangle, KeyRound, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";

import { Button, cn, toast } from "../../ui/index.ts";
import { useNow } from "../workbench/use-now.ts";
import {
  ModelAccessRequestError,
  useModelAccessMutations,
  useModelAccessOverview,
} from "./model-access-api.ts";

const MODE_LABELS: Readonly<Record<ModelAccessMode, string>> = {
  subscription_cli: "Subscription CLI",
  byok_api: "BYOK API key",
  custom_https: "Custom HTTPS endpoint",
  hosted: "Hosted",
};

const PROVIDER_LABELS: Readonly<Record<ByokProviderId, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  openrouter: "OpenRouter",
  custom: "OpenAI-compatible",
};

const DEFAULT_MODEL_BY_PROVIDER: Readonly<Record<ByokProviderId, string>> = {
  anthropic: "claude-sonnet-4-5",
  openai: "gpt-4o",
  google: "gemini-2.5-pro",
  openrouter: "anthropic/claude-sonnet-4-5",
  custom: "gpt-4o-mini",
};

function defaultTargetForMode(
  mode: ModelAccessMode,
  firstCredentialId?: string,
  firstCredentialProvider?: ByokProviderId,
  firstCredentialModel?: string,
): ModelSlotTarget {
  if (mode === "subscription_cli") {
    return {
      mode: "subscription_cli",
      provider: "claude-agent-sdk",
      modelId: "claude-sonnet-4-5",
      cliKind: "claude-code",
    };
  }
  if (mode === "hosted") {
    return {
      mode: "hosted",
      provider: "sigo-hosted",
      modelId: "sigo-brain-default",
    };
  }
  return {
    mode,
    provider: firstCredentialProvider ?? (mode === "custom_https" ? "custom" : "anthropic"),
    modelId: firstCredentialModel ?? DEFAULT_MODEL_BY_PROVIDER[firstCredentialProvider ?? "custom"],
    ...(firstCredentialId !== undefined && { credentialId: firstCredentialId }),
  };
}

/**
 * Bot and environment model-access settings section inside `BotHomePanel`:
 * - Manages encrypted BYOK API keys and SSRF/tool-probe validated custom HTTPS endpoints.
 * - Configures `ModelSlotConfig` (`Brain model`, `Routine cheap model`, `Default coding CLI`) with zero cross-mode fallback.
 * - Surfaces shared environment `QuotaWindowState` banners and detected local CLI subscriptions.
 */
export function BotModelSettingsSection({
  environmentId,
  botId,
}: {
  environmentId: string;
  botId: string;
}) {
  const now = useNow();
  const overviewQuery = useModelAccessOverview(environmentId, botId);
  const { detectClis, upsertCredential, deleteCredential, updateSlots, clearQuota } =
    useModelAccessMutations(environmentId, botId);

  const [addingOpen, setAddingOpen] = useState(false);
  const [credMode, setCredMode] = useState<"byok_api" | "custom_https">("byok_api");
  const [credLabel, setCredLabel] = useState("");
  const [credProvider, setCredProvider] = useState<ByokProviderId>("anthropic");
  const [credApiKey, setCredApiKey] = useState("");
  const [credBaseUrl, setCredBaseUrl] = useState("");
  const [credModelId, setCredModelId] = useState(DEFAULT_MODEL_BY_PROVIDER.anthropic);
  const [formError, setFormError] = useState<string | null>(null);

  const overview = overviewQuery.data;
  if (!overview) {
    return (
      <section aria-label="Models and credentials" className="flex flex-col gap-1.5">
        <h3 className="m-0 px-1 text-body font-bold text-fg">Models and credentials</h3>
        <div className="rounded-card bg-fill-regular px-3 py-2.5 text-caption text-fg-subtle">
          {overviewQuery.isError ? "Could not load model settings." : "Loading model settings…"}
        </div>
      </section>
    );
  }

  const exhaustedWindows = summarizeExhaustedQuotaWindows(overview.quotaWindows, now);
  const activeSlots = overview.effectiveSlots;

  function handleSaveCredential() {
    setFormError(null);
    const trimmedLabel = credLabel.trim() || `${PROVIDER_LABELS[credProvider]} key`;
    const trimmedKey = credApiKey.trim();
    const trimmedModel = credModelId.trim();
    const trimmedUrl = credBaseUrl.trim();
    if (!trimmedKey || !trimmedModel) {
      setFormError("API key and model ID are required.");
      return;
    }
    if (credMode === "custom_https" && !trimmedUrl) {
      setFormError("Custom HTTPS endpoint URL is required.");
      return;
    }

    upsertCredential.mutate(
      {
        label: trimmedLabel,
        provider: credMode === "custom_https" ? "custom" : credProvider,
        mode: credMode,
        apiKey: trimmedKey,
        ...(trimmedUrl ? { baseUrl: trimmedUrl } : {}),
        modelId: trimmedModel,
      },
      {
        onSuccess() {
          toast.success(`Saved ${trimmedLabel}`);
          setAddingOpen(false);
          setCredLabel("");
          setCredApiKey("");
          setCredBaseUrl("");
          setFormError(null);
        },
        onError(error) {
          const message =
            error instanceof ModelAccessRequestError
              ? error.message
              : "Could not verify and save credential.";
          setFormError(message);
        },
      },
    );
  }

  function handleBrainModeChange(nextMode: ModelAccessMode) {
    if (!overview) return;
    const matchingCred = overview.credentials.find((c) => c.mode === nextMode);
    const nextBrain = defaultTargetForMode(
      nextMode,
      matchingCred?.id,
      matchingCred?.provider,
      matchingCred?.modelId,
    );
    updateSlots.mutate(
      { scopeId: botId, brain: nextBrain },
      {
        onSuccess() {
          toast.success(`Brain slot set to ${MODE_LABELS[nextMode]}`);
        },
        onError() {
          toast.error("Could not update brain model slot.");
        },
      },
    );
  }

  function handleBrainCliChange(cliKind: CliSubscriptionKind) {
    updateSlots.mutate(
      {
        scopeId: botId,
        brain: {
          mode: "subscription_cli",
          provider: brainAdapterForCliKind(cliKind),
          modelId:
            cliKind === "codex"
              ? "gpt-5-codex"
              : cliKind === "antigravity"
                ? "antigravity-pro"
                : "claude-sonnet-4-5",
          cliKind,
        },
      },
      {
        onSuccess() {
          toast.success("Updated subscription CLI brain provider.");
        },
      },
    );
  }

  function handleBrainCredentialChange(credentialId: string) {
    if (!overview) return;
    const cred = overview.credentials.find((item) => item.id === credentialId);
    if (!cred) return;
    updateSlots.mutate(
      {
        scopeId: botId,
        brain: {
          mode: cred.mode,
          provider: cred.provider,
          modelId: cred.modelId,
          credentialId: cred.id,
        },
      },
      {
        onSuccess() {
          toast.success(`Assigned ${cred.label} to brain slot.`);
        },
      },
    );
  }

  const credentialsForCurrentMode = overview.credentials.filter(
    (item) => item.mode === activeSlots.brain.mode,
  );

  return (
    <section
      data-slot="bot-model-settings"
      aria-label="Models and credentials"
      className="flex flex-col gap-3"
    >
      <div className="flex items-center justify-between px-1">
        <h3 className="m-0 text-body font-bold text-fg">Models and credentials</h3>
        <button
          type="button"
          data-slot="rescan-cli-button"
          disabled={detectClis.isPending}
          onClick={() => detectClis.mutate()}
          className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-capsule border-0 bg-fill-regular px-2 text-caption font-medium text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-50"
        >
          <RefreshCw aria-hidden="true" className="size-3" />
          <span>Scan CLIs</span>
        </button>
      </div>

      {/* Shared environment QuotaWindowState banner */}
      {exhaustedWindows.length > 0 && (
        <div
          data-slot="quota-window-banner"
          className="flex flex-col gap-2 rounded-card bg-fill-regular p-3 ring-1 ring-status-attention"
        >
          {exhaustedWindows.map((win) => (
            <div key={win.subscriptionKey} className="flex flex-col gap-1.5">
              <div className="flex items-start gap-2">
                <AlertTriangle
                  aria-hidden="true"
                  className="mt-0.5 size-3.5 flex-none text-status-attention"
                />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-body font-medium text-fg">
                    Waiting: quota ({win.subscriptionKey})
                  </span>
                  <span className="text-caption text-fg-muted">
                    {win.resetSummary} · {win.queuedCount} queued · {win.affectedBotCount}{" "}
                    {win.affectedBotCount === 1 ? "Bot" : "Bots"} paused cleanly
                  </span>
                </div>
              </div>
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  disabled={clearQuota.isPending}
                  onClick={() => clearQuota.mutate(win.subscriptionKey)}
                >
                  Retry now
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Brain ModelSlotConfig */}
      <div className="flex flex-col gap-2 rounded-card bg-fill-regular p-3">
        <div className="flex items-center justify-between">
          <span className="text-label font-medium text-fg">Brain model slot</span>
          <span className="font-mono text-caption text-fg-subtle">{activeSlots.brain.modelId}</span>
        </div>
        <div role="radiogroup" aria-label="Brain billing mode" className="grid grid-cols-2 gap-1.5">
          {(["subscription_cli", "byok_api", "custom_https", "hosted"] as const).map((mode) => {
            const selected = activeSlots.brain.mode === mode;
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={selected}
                data-slot="model-mode-option"
                data-mode={mode}
                disabled={updateSlots.isPending}
                onClick={() => handleBrainModeChange(mode)}
                className={cn(
                  "h-7.5 cursor-pointer rounded-capsule border-0 px-2.5 text-caption transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-50",
                  selected
                    ? "bg-accent-dim font-semibold text-fg-on-accent-dim"
                    : "bg-surface-card font-medium text-fg-muted hover:text-fg",
                )}
              >
                {MODE_LABELS[mode]}
              </button>
            );
          })}
        </div>

        {activeSlots.brain.mode === "subscription_cli" && (
          <div className="flex flex-wrap gap-1 pt-1">
            {CLI_SUBSCRIPTION_KINDS.map((kind) => {
              const cli = overview.detectedClis.find((c) => c.id === kind);
              const selected = (activeSlots.brain.cliKind ?? "claude-code") === kind;
              return (
                <button
                  key={kind}
                  type="button"
                  data-slot="brain-cli-option"
                  data-cli={kind}
                  onClick={() => handleBrainCliChange(kind)}
                  className={cn(
                    "h-6.5 cursor-pointer rounded-capsule border-0 px-2.5 text-caption transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                    selected
                      ? "bg-fill-selected font-semibold text-fg ring-1 ring-accent"
                      : "bg-surface-card text-fg-muted hover:text-fg",
                  )}
                >
                  {cli?.displayName ?? kind}
                  {cli?.detected ? " · local" : ""}
                </button>
              );
            })}
          </div>
        )}

        {(activeSlots.brain.mode === "byok_api" || activeSlots.brain.mode === "custom_https") && (
          <div className="flex flex-col gap-1 pt-1">
            {credentialsForCurrentMode.length === 0 ? (
              <span className="text-caption text-fg-subtle">
                No {MODE_LABELS[activeSlots.brain.mode].toLowerCase()} saved yet. Add one below.
              </span>
            ) : (
              credentialsForCurrentMode.map((cred) => {
                const selected = activeSlots.brain.credentialId === cred.id;
                return (
                  <button
                    key={cred.id}
                    type="button"
                    onClick={() => handleBrainCredentialChange(cred.id)}
                    className={cn(
                      "flex cursor-pointer items-center justify-between rounded-row border-0 px-2.5 py-1.5 text-left text-caption transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                      selected
                        ? "bg-fill-selected font-semibold text-fg ring-1 ring-accent"
                        : "bg-surface-card text-fg-muted hover:text-fg",
                    )}
                  >
                    <span className="truncate">{cred.label}</span>
                    <span className="font-mono text-fg-subtle">{cred.modelId}</span>
                  </button>
                );
              })
            )}
          </div>
        )}

        <p className="m-0 text-caption text-fg-subtle">
          Strict billing isolation: credential or quota errors never silently fall back to another
          billing mode.
        </p>
      </div>

      {/* Saved encrypted credentials & custom HTTPS endpoints */}
      <div className="flex flex-col gap-1.5 rounded-card bg-fill-regular p-3">
        <div className="flex items-center justify-between">
          <span className="text-label font-medium text-fg">Saved credentials</span>
          <button
            type="button"
            data-slot="add-credential-toggle"
            onClick={() => {
              setAddingOpen((open) => !open);
              setFormError(null);
            }}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-capsule border-0 bg-surface-card px-2.5 text-caption font-medium text-accent transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <Plus aria-hidden="true" className="size-3" />
            <span>{addingOpen ? "Close" : "Add key or endpoint"}</span>
          </button>
        </div>

        {overview.credentials.length === 0 && !addingOpen && (
          <span className="text-caption text-fg-subtle">
            No BYOK API keys or custom HTTPS endpoints stored on this computer.
          </span>
        )}

        {overview.credentials.map((cred) => (
          <div
            key={cred.id}
            data-slot="saved-credential-row"
            data-credential-id={cred.id}
            className="flex items-center gap-2 rounded-row bg-surface-card px-2.5 py-2"
          >
            <KeyRound aria-hidden="true" className="size-3.5 flex-none text-fg-muted" />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-caption font-medium text-fg">{cred.label}</span>
              <span className="truncate font-mono text-caption text-fg-subtle">
                {cred.modelId} · {cred.keyHint}
              </span>
            </div>
            <button
              type="button"
              aria-label={`Delete ${cred.label}`}
              disabled={deleteCredential.isPending}
              onClick={() =>
                deleteCredential.mutate(cred.id, {
                  onSuccess() {
                    toast.success(`Removed ${cred.label}`);
                  },
                })
              }
              className="grid size-6 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle transition-colors hover:bg-fill-hover hover:text-danger"
            >
              <Trash2 aria-hidden="true" className="size-3.5" />
            </button>
          </div>
        ))}

        {addingOpen && (
          <div
            data-slot="add-credential-form"
            className="mt-1 flex flex-col gap-2 rounded-row bg-surface-card p-2.5"
          >
            <div role="radiogroup" aria-label="Credential type" className="grid grid-cols-2 gap-1">
              {(
                [
                  { id: "byok_api", label: "BYOK API key" },
                  { id: "custom_https", label: "Custom HTTPS" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={credMode === item.id}
                  data-slot="credential-kind-option"
                  data-kind={item.id}
                  onClick={() => {
                    setCredMode(item.id);
                    if (item.id === "custom_https") {
                      setCredProvider("custom");
                      setCredModelId("gpt-4o-mini");
                    } else if (credProvider === "custom") {
                      setCredProvider("anthropic");
                      setCredModelId(DEFAULT_MODEL_BY_PROVIDER.anthropic);
                    }
                    setFormError(null);
                  }}
                  className={cn(
                    "h-7 cursor-pointer rounded-capsule border-0 px-2 text-caption transition-colors",
                    credMode === item.id
                      ? "bg-accent-dim font-semibold text-fg-on-accent-dim"
                      : "bg-fill-regular text-fg-muted hover:text-fg",
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {credMode === "byok_api" && (
              <label className="flex flex-col gap-1">
                <span className="text-caption text-fg-muted">Provider</span>
                <select
                  aria-label="Provider"
                  value={credProvider}
                  onChange={(event) => {
                    const next = event.target.value as ByokProviderId;
                    setCredProvider(next);
                    setCredModelId(DEFAULT_MODEL_BY_PROVIDER[next]);
                  }}
                  className="h-8 rounded-capsule border-0 bg-fill-regular px-3 text-caption text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
                >
                  {BYOK_PROVIDER_IDS.filter((id) => id !== "custom").map((id) => (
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
                value={credLabel}
                onChange={(event) => setCredLabel(event.target.value)}
                placeholder="Work Anthropic or Custom Gateway"
                className="h-8 rounded-capsule border-0 bg-fill-regular px-3 text-caption text-fg outline-none placeholder:text-fg-subtle focus-visible:ring-2 focus-visible:ring-line-focus"
              />
            </label>

            {credMode === "custom_https" && (
              <label className="flex flex-col gap-1">
                <span className="text-caption text-fg-muted">HTTPS endpoint URL</span>
                <input
                  type="url"
                  value={credBaseUrl}
                  onChange={(event) => setCredBaseUrl(event.target.value)}
                  placeholder="https://api.example.com/v1"
                  className="h-8 rounded-capsule border-0 bg-fill-regular px-3 font-mono text-caption text-fg outline-none placeholder:text-fg-subtle focus-visible:ring-2 focus-visible:ring-line-focus"
                />
              </label>
            )}

            <label className="flex flex-col gap-1">
              <span className="text-caption text-fg-muted">Model ID</span>
              <input
                type="text"
                value={credModelId}
                onChange={(event) => setCredModelId(event.target.value)}
                placeholder="claude-sonnet-4-5"
                className="h-8 rounded-capsule border-0 bg-fill-regular px-3 font-mono text-caption text-fg outline-none placeholder:text-fg-subtle focus-visible:ring-2 focus-visible:ring-line-focus"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-caption text-fg-muted">API key</span>
              <input
                type="password"
                value={credApiKey}
                onChange={(event) => setCredApiKey(event.target.value)}
                placeholder="sk-..."
                autoComplete="off"
                className="h-8 rounded-capsule border-0 bg-fill-regular px-3 font-mono text-caption text-fg outline-none placeholder:text-fg-subtle focus-visible:ring-2 focus-visible:ring-line-focus"
              />
            </label>

            {formError && (
              <p
                role="alert"
                data-slot="credential-form-error"
                className="m-0 text-caption text-danger"
              >
                {formError}
              </p>
            )}

            <div className="flex justify-end gap-1.5 pt-1">
              <Button
                type="button"
                size="small"
                variant="secondary"
                onClick={() => setAddingOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="small"
                variant="accent"
                disabled={upsertCredential.isPending}
                onClick={handleSaveCredential}
              >
                {upsertCredential.isPending ? "Verifying…" : "Verify & save"}
              </Button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

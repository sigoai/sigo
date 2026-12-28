import type { ModelProviderProtocol } from "@sigo/model-access/contract";
import {
  CUSTOM_ENDPOINT_COPY,
  canSubmitCustomEndpoint,
  customEndpointModelCountLabel,
  effectiveCustomModelId,
  getCustomEndpointErrorPresentation,
  type AddProviderFlowState,
} from "@sigo/model-access/headless";
import { AlertCircle, Check, Loader2 } from "lucide-react";
import { useRef } from "react";

import { cn, thinScrollPointer } from "../../../ui/index.ts";

const CHIP_BTN =
  "inline-flex h-6.5 flex-none cursor-pointer items-center rounded-capsule border-0 bg-surface-popover px-2.5 text-label font-medium whitespace-nowrap text-fg shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50";

const FOOTER_CAPSULE =
  "inline-flex h-8 flex-none items-center gap-1.5 rounded-capsule border-0 px-4 text-body transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus";

const PLAIN_FIELD =
  "flex h-9.5 items-center gap-2 rounded-inner bg-fill-regular pr-1.5 pl-3 text-body transition-shadow ring-1 ring-line-control ring-inset focus-within:ring-1.5 focus-within:ring-accent";

function endpointHostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl.trim()).host;
  } catch {
    return "this endpoint";
  }
}

export interface AddProviderCustomStepProps {
  readonly state: AddProviderFlowState;
  readonly computerName: string;
  readonly onBaseUrlChange: (baseUrl: string) => void;
  readonly onBaseUrlBlur: () => void;
  readonly onProtocolChange: (protocol: ModelProviderProtocol) => void;
  readonly onApiKeyChange: (apiKey: string) => void;
  readonly onPasteApiKeyClick: () => void;
  readonly onSelectModel: (modelId: string) => void;
  readonly onManualModelChange: (modelId: string) => void;
  readonly onRefreshModels: () => void;
  readonly onCancel: () => void;
  readonly onSubmit: () => void;
}

/**
 * Step: `connect-custom` (`DeskAddProvider.dc.html` `step=custom`, Decision 0132, SIGO-806).
 * Asks for Base URL, API format (`OpenAI API` / `Anthropic API`), optional API key, and
 * discovers models live from `/models` with manual Model ID fallback on discovery error.
 */
export function AddProviderCustomStep({
  state,
  computerName,
  onBaseUrlChange,
  onBaseUrlBlur,
  onProtocolChange,
  onApiKeyChange,
  onPasteApiKeyClick,
  onSelectModel,
  onManualModelChange,
  onRefreshModels,
  onCancel,
  onSubmit,
}: AddProviderCustomStepProps) {
  const apiKeyRef = useRef<HTMLInputElement>(null);
  const activeModelId = effectiveCustomModelId(state);
  const canSubmit = canSubmitCustomEndpoint(state);
  const isVerifying = state.customVerifying;
  const countLabel = customEndpointModelCountLabel(
    state.customDiscoveryStatus,
    state.customDiscoveredModels.length,
  );
  const hasDiscoveredModels = state.customDiscoveredModels.length > 0;
  const errorPresentation =
    state.customErrorCode !== null
      ? getCustomEndpointErrorPresentation({
          errorCode: state.customErrorCode,
          message: state.customErrorMessage,
          modelId: activeModelId,
          baseUrl: state.customBaseUrl,
          computerName,
        })
      : null;

  return (
    <form
      data-slot="add-provider-custom"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSubmit) onSubmit();
      }}
      className="mt-0 flex w-full max-w-none flex-col gap-3.5"
    >
      <p className="m-0 text-body leading-4.75 text-fg-muted">{CUSTOM_ENDPOINT_COPY.lead}</p>

      <label className="flex flex-col gap-1.5">
        <span className="text-label font-semibold text-fg">
          {CUSTOM_ENDPOINT_COPY.baseUrlLabel}
        </span>
        <span
          className={cn(
            PLAIN_FIELD,
            errorPresentation?.outlineBaseUrl && "ring-1.5 ring-danger ring-inset",
            isVerifying && "opacity-60",
          )}
        >
          <input
            type="url"
            aria-label={CUSTOM_ENDPOINT_COPY.baseUrlLabel}
            aria-invalid={errorPresentation?.outlineBaseUrl ? "true" : "false"}
            autoComplete="off"
            spellCheck={false}
            disabled={isVerifying}
            placeholder={CUSTOM_ENDPOINT_COPY.baseUrlPlaceholder}
            value={state.customBaseUrl}
            onChange={(event) => onBaseUrlChange(event.target.value)}
            onBlur={onBaseUrlBlur}
            className="h-full min-w-0 flex-1 border-0 bg-transparent font-mono text-label text-fg outline-none placeholder:font-sans placeholder:text-fg-subtle disabled:cursor-default"
          />
        </span>
      </label>

      <div className="flex flex-col gap-1.5">
        <span className="text-label font-semibold text-fg">
          {CUSTOM_ENDPOINT_COPY.protocolLabel}
        </span>
        <div
          role="radiogroup"
          aria-label="API format"
          data-slot="custom-endpoint-protocol"
          className="flex gap-0.5 rounded-capsule bg-fill-regular p-0.5"
        >
          {(
            [
              { value: "openai-completions", label: CUSTOM_ENDPOINT_COPY.openAiOption },
              { value: "anthropic-messages", label: CUSTOM_ENDPOINT_COPY.anthropicOption },
            ] as const
          ).map((option) => {
            const checked = state.customProtocol === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={checked}
                disabled={isVerifying}
                onClick={() => onProtocolChange(option.value)}
                className={cn(
                  "h-7 flex-1 cursor-pointer rounded-capsule border-0 text-label transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default",
                  checked
                    ? "bg-fill-segment-on font-semibold text-fg"
                    : "bg-transparent text-fg-muted hover:text-fg",
                )}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      <label className="flex flex-col gap-1.5">
        <span className="text-label font-semibold text-fg">
          {CUSTOM_ENDPOINT_COPY.apiKeyLabel}{" "}
          <span className="font-normal text-fg-subtle">{CUSTOM_ENDPOINT_COPY.apiKeyOptional}</span>
        </span>
        <span
          className={cn(
            PLAIN_FIELD,
            errorPresentation?.outlineApiKey && "ring-1.5 ring-danger ring-inset",
            isVerifying && "opacity-60",
          )}
        >
          <input
            ref={apiKeyRef}
            type="password"
            aria-label={CUSTOM_ENDPOINT_COPY.apiKeyLabel}
            aria-invalid={errorPresentation?.outlineApiKey ? "true" : "false"}
            autoComplete="off"
            spellCheck={false}
            disabled={isVerifying}
            placeholder={CUSTOM_ENDPOINT_COPY.apiKeyPlaceholder}
            value={state.customApiKey}
            onChange={(event) => onApiKeyChange(event.target.value)}
            className="h-full min-w-0 flex-1 border-0 bg-transparent font-mono text-label text-fg outline-none placeholder:font-sans placeholder:text-fg-subtle disabled:cursor-default"
          />
          <button
            type="button"
            disabled={isVerifying}
            data-slot="custom-endpoint-paste"
            onClick={() => {
              onPasteApiKeyClick();
              apiKeyRef.current?.focus();
            }}
            className={CHIP_BTN}
          >
            Paste
          </button>
        </span>
      </label>

      <div className="flex flex-col gap-1.5">
        <span className="text-label font-semibold text-fg">
          {CUSTOM_ENDPOINT_COPY.modelLabel}
          {countLabel && <span className="font-normal text-fg-subtle"> {countLabel}</span>}
        </span>

        {hasDiscoveredModels ? (
          <div
            role="listbox"
            aria-label={CUSTOM_ENDPOINT_COPY.modelLabel}
            data-slot="custom-endpoint-models"
            {...thinScrollPointer}
            className="thin-scroll max-h-40 overflow-y-auto rounded-card bg-fill-regular"
          >
            {state.customDiscoveredModels.map((modelId, index) => {
              const selected = modelId === activeModelId;
              return (
                <button
                  key={modelId}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  disabled={isVerifying}
                  onClick={() => onSelectModel(modelId)}
                  className={cn(
                    "flex min-h-9 w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-3 text-left text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default",
                    index > 0 && "border-t border-line-hair",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-label text-fg">
                    {modelId}
                  </span>
                  {selected && (
                    <Check aria-hidden="true" className="size-3.5 flex-none text-accent" />
                  )}
                </button>
              );
            })}
          </div>
        ) : state.customDiscoveryStatus === "loading" ? (
          <p
            role="status"
            data-slot="custom-endpoint-loading-models"
            className="m-0 flex min-h-9.5 items-center gap-2 rounded-inner bg-fill-regular px-3 text-label text-fg-muted"
          >
            <Loader2 aria-hidden="true" className="size-3.5 flex-none animate-spin" />
            Fetching models from {endpointHostOf(state.customBaseUrl)}…
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            <span className={cn(PLAIN_FIELD, isVerifying && "opacity-60")}>
              <input
                type="text"
                aria-label="Model ID"
                autoComplete="off"
                spellCheck={false}
                disabled={isVerifying}
                placeholder={CUSTOM_ENDPOINT_COPY.manualModelPlaceholder}
                value={state.customManualModelId}
                onChange={(event) => onManualModelChange(event.target.value)}
                className="h-full min-w-0 flex-1 border-0 bg-transparent font-mono text-label text-fg outline-none placeholder:font-sans placeholder:text-fg-subtle disabled:cursor-default"
              />
              {state.customBaseUrl.trim().length > 0 && (
                <button
                  type="button"
                  disabled={isVerifying}
                  data-slot="custom-endpoint-fetch-models"
                  onClick={onRefreshModels}
                  className={CHIP_BTN}
                >
                  Load models
                </button>
              )}
            </span>
            {state.customDiscoveryStatus === "error" && (
              <p
                data-slot="custom-endpoint-discovery-note"
                className="m-0 text-label leading-4.25 text-fg-muted"
              >
                {CUSTOM_ENDPOINT_COPY.manualFallbackNote}
              </p>
            )}
          </div>
        )}
      </div>

      {isVerifying && (
        <p
          role="status"
          data-slot="custom-endpoint-verifying"
          className="m-0 flex items-center gap-2 text-label text-fg-muted"
        >
          <Loader2 aria-hidden="true" className="size-3.5 flex-none animate-spin" />
          {computerName} is testing tool calls on {endpointHostOf(state.customBaseUrl)}…
        </p>
      )}

      {errorPresentation && (
        <p
          role="alert"
          data-slot="add-provider-error"
          data-error-code={state.customErrorCode ?? undefined}
          className="-mt-1.5 mb-0 flex gap-1.5 text-label leading-4.25"
        >
          <AlertCircle
            aria-hidden="true"
            className={cn(
              "mt-0.5 size-3.25 flex-none",
              errorPresentation.tone === "danger" ? "text-danger" : "text-status-attention",
            )}
          />
          <span>
            <span
              className={cn(
                "font-semibold",
                errorPresentation.tone === "danger" ? "text-danger" : "text-status-attention",
              )}
            >
              {errorPresentation.title}.
            </span>{" "}
            <span className="text-fg-muted">{errorPresentation.body}</span>
          </span>
        </p>
      )}

      <footer className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          disabled={isVerifying}
          onClick={onCancel}
          className={cn(
            FOOTER_CAPSULE,
            "cursor-pointer bg-fill-regular font-medium text-fg hover:bg-fill-hover disabled:cursor-default disabled:opacity-50",
          )}
        >
          Cancel
        </button>
        <button
          type="submit"
          data-slot="add-provider-submit"
          disabled={!canSubmit}
          aria-disabled={!canSubmit ? "true" : "false"}
          className={cn(
            FOOTER_CAPSULE,
            "font-semibold",
            canSubmit
              ? "cursor-pointer bg-fill-primary text-fg-on-primary hover:opacity-90"
              : "cursor-default bg-fill-faint text-fg-disabled",
          )}
        >
          {isVerifying && <Loader2 aria-hidden="true" className="size-3 animate-spin" />}
          {isVerifying ? "Verifying…" : "Verify and connect"}
        </button>
      </footer>
    </form>
  );
}

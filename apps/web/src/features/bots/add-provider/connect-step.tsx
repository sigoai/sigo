import {
  findCuratedModel,
  getModelProvider,
  type ByokProviderId,
} from "@sigo/model-access/contract";
import {
  addProviderFlowCopy,
  canSubmitAddProviderKey,
  getProviderProbeErrorPresentation,
  providerIndefiniteArticle,
  type AddProviderFlowState,
} from "@sigo/model-access/headless";
import { AlertCircle, ArrowUpRight, Check, Loader2, X } from "lucide-react";
import { useRef } from "react";

import { cn } from "../../../ui/index.ts";
import { ProviderMarkTile } from "./provider-marks.tsx";

const CHIP_BTN =
  "inline-flex h-6.5 flex-none cursor-pointer items-center rounded-capsule border-0 bg-surface-popover px-2.5 text-label font-medium whitespace-nowrap text-fg shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus";

const FOOTER_CAPSULE =
  "inline-flex h-8 flex-none items-center gap-1.5 rounded-capsule border-0 px-4 text-body transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus";

export interface AddProviderConnectStepProps {
  readonly state: AddProviderFlowState;
  readonly providerId: ByokProviderId;
  readonly computerName: string;
  readonly customDisplayName?: string | undefined;
  readonly customBaseUrl?: string | undefined;
  readonly currentKeyLast4?: string | undefined;
  readonly onApiKeyChange: (apiKey: string) => void;
  readonly onPasteClick: () => void;
  readonly onClearClick: () => void;
  readonly onSwitchProvider: () => void;
  readonly onOpenModelPicker: () => void;
  readonly onSelectModel: (modelId: string) => void;
  readonly onCancel: () => void;
  readonly onSubmit: () => void;
}

/**
 * Steps: `connect`, `filled`, `wrongProvider`, `verifying`, `failed` (and `replace` shell)
 * matching `DeskAddProvider.dc.html` and Decision 0132.
 */
export function AddProviderConnectStep({
  state,
  providerId,
  computerName,
  customDisplayName,
  customBaseUrl,
  currentKeyLast4,
  onApiKeyChange,
  onPasteClick,
  onClearClick,
  onSwitchProvider,
  onOpenModelPicker,
  onSelectModel,
  onCancel,
  onSubmit,
}: AddProviderConnectStepProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const provider = getModelProvider(providerId);
  const activeModelId = state.selectedModelId ?? provider.recommendedModel;
  const activeModel =
    providerId === "custom"
      ? undefined
      : (findCuratedModel(providerId, activeModelId) ?? provider.models[0]);
  const modelDisplayName = activeModel?.displayName ?? activeModelId;
  const copy = addProviderFlowCopy({
    providerId,
    computerName,
    modelId: activeModelId,
    modelDisplayName,
    customDisplayName,
    customBaseUrl,
  });

  const isReplace = state.mode === "replace" || state.step === "replace";
  const isVerifying = state.step === "verifying";
  const isFailed = state.step === "failed" && state.errorCode !== null;
  const filled = state.apiKey.length > 0;
  const canSubmit = canSubmitAddProviderKey(state);
  const showPaste = !filled && !isVerifying;
  const showClear = filled && !isVerifying;
  const showHelp = !isFailed && !isVerifying;
  const fieldLabel = isReplace ? "New API key" : "API key";
  const submitLabel = isVerifying
    ? "Verifying…"
    : isReplace
      ? "Verify and replace"
      : "Verify and connect";

  const errorPresentation =
    isFailed && state.errorCode !== null
      ? getProviderProbeErrorPresentation({
          errorCode: state.errorCode,
          providerId,
          modelDisplayName,
          computerName,
          customDisplayName,
          customBaseUrl,
        })
      : null;

  const isDangerOutline = errorPresentation?.outlineInput === true;
  const otherProvider = state.detectedOtherProvider
    ? getModelProvider(state.detectedOtherProvider)
    : null;

  return (
    <form
      data-slot="add-provider-connect"
      data-step={state.step}
      onSubmit={(event) => {
        event.preventDefault();
        if (canSubmit) onSubmit();
      }}
      className="mt-0 flex w-full max-w-none flex-col gap-3.5"
    >
      <p className="m-0 text-body leading-4.75 text-fg-muted">
        {isReplace ? copy.replaceLead : copy.connectLead}
      </p>

      {isReplace && currentKeyLast4 && (
        <div className="flex items-center gap-2.5 rounded-inner bg-fill-regular px-3 py-2.5">
          <span className="flex-1 text-label text-fg-muted">Current key</span>
          <span className="font-mono text-label text-fg">••••{currentKeyLast4}</span>
        </div>
      )}

      <label className="flex flex-col gap-1.5">
        <span className="text-label font-semibold text-fg">{fieldLabel}</span>
        <span
          data-slot="add-provider-key-field"
          className={cn(
            "flex h-9.5 items-center gap-2 rounded-inner bg-fill-regular pr-1.5 pl-3 text-body transition-shadow",
            isDangerOutline
              ? "ring-[0.09375rem] ring-danger ring-inset"
              : isVerifying
                ? "opacity-60 ring-1 ring-line-control ring-inset"
                : filled
                  ? "ring-[0.09375rem] ring-accent ring-inset"
                  : "ring-1 ring-line-control ring-inset focus-within:ring-[0.09375rem] focus-within:ring-accent",
          )}
        >
          <input
            ref={inputRef}
            type="password"
            aria-label={fieldLabel}
            aria-invalid={isDangerOutline ? "true" : "false"}
            autoComplete="off"
            spellCheck={false}
            disabled={isVerifying}
            placeholder="Paste your key"
            value={state.apiKey}
            onChange={(event) => onApiKeyChange(event.target.value)}
            className="h-full min-w-0 flex-1 border-0 bg-transparent font-mono text-body text-fg outline-none placeholder:font-sans placeholder:text-fg-subtle disabled:cursor-default"
          />
          {showPaste && (
            <button
              type="button"
              data-slot="add-provider-paste"
              onClick={() => {
                onPasteClick();
                inputRef.current?.focus();
              }}
              className={CHIP_BTN}
            >
              Paste
            </button>
          )}
          {showClear && (
            <button
              type="button"
              aria-label="Clear key"
              data-slot="add-provider-clear"
              onClick={() => {
                onClearClick();
                inputRef.current?.focus();
              }}
              className="grid size-6 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              <X aria-hidden="true" className="size-3" />
            </button>
          )}
        </span>
      </label>

      {otherProvider && state.detectedOtherProvider && (
        <div
          role="status"
          data-slot="add-provider-wrong-provider"
          className="flex items-center gap-2.5 rounded-inner bg-fill-regular px-3 py-2.5"
        >
          <ProviderMarkTile
            markId={state.detectedOtherProvider}
            label={otherProvider.displayName}
            size="sm"
          />
          <span className="flex-1 text-label leading-4.25 text-fg">
            This looks like {providerIndefiniteArticle(state.detectedOtherProvider)}{" "}
            <strong>{otherProvider.displayName}</strong> key.
          </span>
          <button
            type="button"
            data-slot="add-provider-switch"
            onClick={onSwitchProvider}
            className={CHIP_BTN}
          >
            Connect {otherProvider.displayName}
          </button>
        </div>
      )}

      {errorPresentation && (
        <p
          role="alert"
          data-slot="add-provider-error"
          data-error-code={state.errorCode ?? undefined}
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
            {errorPresentation.action && (
              <>
                {" "}
                {errorPresentation.action.kind === "open_url" ? (
                  <a
                    href={errorPresentation.action.url}
                    target="_blank"
                    rel="noreferrer"
                    className="font-medium text-accent underline underline-offset-2"
                  >
                    {errorPresentation.action.label}
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={
                      errorPresentation.action.kind === "retry" ? onSubmit : onOpenModelPicker
                    }
                    className="cursor-pointer border-0 bg-transparent p-0 text-label font-medium text-accent underline underline-offset-2"
                  >
                    {errorPresentation.action.label}
                  </button>
                )}
              </>
            )}
          </span>
        </p>
      )}

      {state.pickingFallbackModel && provider.models.length > 0 && (
        <div
          role="listbox"
          aria-label="Pick another model"
          data-slot="add-provider-fallback-models"
          className="overflow-hidden rounded-card bg-fill-regular"
        >
          {provider.models.map((model, index) => {
            const selected = model.id === activeModelId;
            return (
              <button
                key={model.id}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => onSelectModel(model.id)}
                className={cn(
                  "flex min-h-10 w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-3 py-2 text-left text-body text-fg transition-colors hover:bg-fill-hover",
                  index > 0 && "border-t border-line-hair",
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{model.displayName}</span>
                  {model.description && (
                    <span className="block text-label text-fg-muted">{model.description}</span>
                  )}
                </span>
                {selected && (
                  <Check aria-hidden="true" className="size-3.5 flex-none text-accent" />
                )}
              </button>
            );
          })}
        </div>
      )}

      {isVerifying && (
        <p
          role="status"
          data-slot="add-provider-verifying"
          className="m-0 flex items-center gap-2 text-label text-fg-muted"
        >
          <Loader2 aria-hidden="true" className="size-3.5 flex-none animate-spin" />
          {copy.verifyingStatus}
        </p>
      )}

      {showHelp && (
        <>
          {copy.keyUrl && (
            <a
              href={copy.keyUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 self-start text-label font-medium text-accent no-underline hover:underline"
            >
              {copy.getKeyLinkLabel}
              <ArrowUpRight aria-hidden="true" className="size-3" />
            </a>
          )}
          <p className="-mt-1.5 mb-0 text-label leading-4.25 text-fg-muted">
            {copy.storageFootnote}
          </p>
        </>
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
          {submitLabel}
        </button>
      </footer>
    </form>
  );
}

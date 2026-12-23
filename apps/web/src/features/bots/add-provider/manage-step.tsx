import {
  findCuratedModel,
  getCredentialDisplayName,
  getModelProvider,
  type CredentialBalanceResult,
  type ModelCredentialSummary,
  type ProviderProbeErrorCode,
} from "@sigo/model-access/contract";
import {
  READINESS_DOT_CLASSES,
  buildManageCredentialFacts,
  getProviderProbeErrorPresentation,
} from "@sigo/model-access/headless";
import { AlertCircle, Loader2 } from "lucide-react";

import { cn } from "../../../ui/index.ts";

const FOOTER_CAPSULE =
  "inline-flex h-8 flex-none items-center gap-1.5 rounded-capsule border-0 px-4 text-body transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus";

export interface AddProviderManageStepProps {
  readonly credential: ModelCredentialSummary;
  readonly computerName: string;
  readonly usedByBotNames: readonly string[];
  readonly balance?: CredentialBalanceResult | undefined;
  readonly balanceLoading?: boolean | undefined;
  readonly rechecking?: boolean | undefined;
  readonly recheckErrorCode?: ProviderProbeErrorCode | null | undefined;
  readonly now?: number | undefined;
  readonly onDisconnect: () => void;
  readonly onCheckAgain: () => void;
  readonly onReplaceKey: () => void;
}

/**
 * Step: `manage` — fact list (Status, API key, Saved on, Sent only to, Used by, Balance/Spending)
 * plus Disconnect, Check again, and Replace key actions (`DeskAddProvider.dc.html`, Decision 0132).
 */
export function AddProviderManageStep({
  credential,
  computerName,
  usedByBotNames,
  balance,
  balanceLoading = false,
  rechecking = false,
  recheckErrorCode = null,
  now,
  onDisconnect,
  onCheckAgain,
  onReplaceKey,
}: AddProviderManageStepProps) {
  const facts = buildManageCredentialFacts({
    credential,
    computerName,
    usedByBotNames,
    balance,
    balanceLoading,
    now,
  });

  const recommendedModelId = getModelProvider(credential.provider).recommendedModel;
  const customDisplayName =
    credential.provider === "custom" ? getCredentialDisplayName(credential) : undefined;
  const errorPresentation =
    recheckErrorCode !== null
      ? getProviderProbeErrorPresentation({
          errorCode: recheckErrorCode,
          providerId: credential.provider,
          modelDisplayName:
            credential.provider === "custom"
              ? "this model"
              : (findCuratedModel(credential.provider, recommendedModelId)?.displayName ??
                recommendedModelId),
          computerName,
          customDisplayName,
          customBaseUrl: credential.baseUrl,
        })
      : null;

  return (
    <div data-slot="add-provider-manage" className="flex flex-col gap-3.5">
      <div className="overflow-hidden rounded-card bg-fill-regular">
        {facts.map((fact, index) => (
          <div
            key={fact.label}
            data-slot="add-provider-fact-row"
            className={cn(
              "flex min-h-11 items-center gap-3 px-3 py-2 text-body",
              index > 0 && "border-t border-line-hair",
            )}
          >
            <span className="w-27 flex-none text-fg-muted">{fact.label}</span>
            <span
              className={cn(
                "flex min-w-0 flex-1 items-center gap-1.5 text-fg",
                fact.mono && "font-mono text-label",
              )}
            >
              {fact.dotTone && (
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.75 flex-none rounded-capsule",
                    READINESS_DOT_CLASSES[fact.dotTone],
                  )}
                />
              )}
              <span className="truncate">{fact.value}</span>
            </span>
            {fact.linkLabel && fact.linkUrl && (
              <a
                href={fact.linkUrl}
                target="_blank"
                rel="noreferrer"
                className="flex-none text-label font-medium text-accent underline underline-offset-2"
              >
                {fact.linkLabel}
              </a>
            )}
          </div>
        ))}
      </div>

      {errorPresentation && (
        <p
          role="alert"
          data-slot="add-provider-recheck-error"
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

      <footer className="flex items-center gap-2 pt-1">
        <button
          type="button"
          data-slot="add-provider-disconnect-trigger"
          disabled={rechecking}
          onClick={onDisconnect}
          className="inline-flex h-8 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-transparent px-2 text-body font-medium text-danger transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50"
        >
          Disconnect
        </button>
        <span className="flex-1" />
        <button
          type="button"
          data-slot="add-provider-check-again"
          disabled={rechecking}
          onClick={onCheckAgain}
          className={cn(
            FOOTER_CAPSULE,
            "cursor-pointer bg-fill-regular font-medium text-fg hover:bg-fill-hover disabled:cursor-default disabled:opacity-60",
          )}
        >
          {rechecking && <Loader2 aria-hidden="true" className="size-3 animate-spin" />}
          Check again
        </button>
        <button
          type="button"
          data-slot="add-provider-replace-trigger"
          disabled={rechecking}
          onClick={onReplaceKey}
          className={cn(
            FOOTER_CAPSULE,
            "cursor-pointer bg-fill-primary font-semibold text-fg-on-primary hover:opacity-90 disabled:cursor-default disabled:opacity-60",
          )}
        >
          Replace key
        </button>
      </footer>
    </div>
  );
}

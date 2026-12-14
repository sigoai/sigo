import type { ModelSlotTarget } from "@sigo/model-access/contract";
import {
  READINESS_DOT_CLASSES,
  buildDisconnectCopy,
  type ReplacementModelOption,
} from "@sigo/model-access/headless";
import { AlertCircle, ChevronDown, Loader2 } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  cn,
} from "../../../ui/index.ts";

const FOOTER_CAPSULE =
  "inline-flex h-8 flex-none items-center gap-1.5 rounded-capsule border-0 px-4 text-body transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus";

export interface AddProviderDisconnectStepProps {
  readonly providerName: string;
  readonly computerName: string;
  readonly affectedBotNames: readonly string[];
  readonly replacementOptions: readonly ReplacementModelOption[];
  readonly selectedTarget: ModelSlotTarget | null;
  readonly disconnecting?: boolean | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly onSelectReplacement: (target: ModelSlotTarget) => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

function targetMatchesOption(
  option: ReplacementModelOption,
  target: ModelSlotTarget | null,
): boolean {
  if (!target) return false;
  if (option.target.mode !== target.mode) return false;
  if (target.mode === "subscription_cli") {
    return option.target.cliKind === target.cliKind;
  }
  return option.target.credentialId === target.credentialId;
}

/**
 * Step: `disconnect` — names Bots using the key and requires choosing a replacement model before
 * atomically rewiring Bots and deleting the key (`DeskAddProvider.dc.html`, Decision 0132).
 */
export function AddProviderDisconnectStep({
  providerName,
  computerName,
  affectedBotNames,
  replacementOptions,
  selectedTarget,
  disconnecting = false,
  errorMessage = null,
  onSelectReplacement,
  onCancel,
  onConfirm,
}: AddProviderDisconnectStepProps) {
  const copy = buildDisconnectCopy({ providerName, computerName, affectedBotNames });
  const selectedOption =
    replacementOptions.find((opt) => targetMatchesOption(opt, selectedTarget)) ?? null;
  const needsReplacement = affectedBotNames.length > 0;
  const canConfirm = !disconnecting && (!needsReplacement || selectedOption !== null);

  return (
    <div data-slot="add-provider-disconnect" className="flex flex-col gap-3.5">
      <p className="m-0 text-body leading-4.75 text-fg-muted">{copy.lead}</p>

      {needsReplacement && copy.selectLabel && (
        <div className="flex flex-col gap-1.5">
          <span id="disconnect-replacement-label" className="text-label font-semibold text-fg">
            {copy.selectLabel}
          </span>
          {replacementOptions.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-describedby="disconnect-replacement-label"
                  data-slot="add-provider-replacement-picker"
                  disabled={disconnecting}
                  className="flex h-9.5 w-full cursor-pointer items-center justify-between gap-2 rounded-inner border-0 bg-fill-regular px-3 text-left text-body text-fg ring-1 ring-line-control transition-colors outline-none ring-inset hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-60"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {selectedOption ? (
                      <>
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-1.75 flex-none rounded-capsule",
                            READINESS_DOT_CLASSES[selectedOption.tone],
                          )}
                        />
                        <span className="truncate">{selectedOption.label}</span>
                      </>
                    ) : (
                      <span className="text-fg-subtle">Choose a model</span>
                    )}
                  </span>
                  <ChevronDown aria-hidden="true" className="size-2.5 flex-none text-fg-subtle" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-72">
                <DropdownMenuRadioGroup
                  value={selectedOption?.key ?? ""}
                  onValueChange={(nextKey) => {
                    const matched = replacementOptions.find((opt) => opt.key === nextKey);
                    if (matched) onSelectReplacement(matched.target);
                  }}
                >
                  {replacementOptions.map((option) => (
                    <DropdownMenuRadioItem key={option.key} value={option.key}>
                      <span className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-1.75 flex-none rounded-capsule",
                            READINESS_DOT_CLASSES[option.tone],
                          )}
                        />
                        <span>{option.label}</span>
                      </span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <p
              data-slot="add-provider-no-replacement"
              className="m-0 rounded-inner bg-fill-regular px-3 py-2.5 text-label text-fg-muted"
            >
              Connect another provider or sign in to a coding plan on {computerName} before
              disconnecting.
            </p>
          )}
        </div>
      )}

      {errorMessage && (
        <p
          role="alert"
          data-slot="add-provider-disconnect-error"
          className="-mt-1.5 mb-0 flex gap-1.5 text-label leading-4.25"
        >
          <AlertCircle aria-hidden="true" className="mt-0.5 size-3.25 flex-none text-danger" />
          <span className="text-danger">{errorMessage}</span>
        </p>
      )}

      <footer className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          disabled={disconnecting}
          onClick={onCancel}
          className={cn(
            FOOTER_CAPSULE,
            "cursor-pointer bg-fill-regular font-medium text-fg hover:bg-fill-hover disabled:cursor-default disabled:opacity-50",
          )}
        >
          Cancel
        </button>
        <button
          type="button"
          data-slot="add-provider-disconnect-confirm"
          disabled={!canConfirm}
          aria-disabled={!canConfirm ? "true" : "false"}
          onClick={onConfirm}
          className={cn(
            FOOTER_CAPSULE,
            "font-semibold",
            canConfirm
              ? "cursor-pointer bg-danger text-fg-on-accent hover:opacity-90"
              : "cursor-default bg-fill-faint text-fg-disabled",
          )}
        >
          {disconnecting && <Loader2 aria-hidden="true" className="size-3 animate-spin" />}
          {copy.confirmLabel}
        </button>
      </footer>
    </div>
  );
}

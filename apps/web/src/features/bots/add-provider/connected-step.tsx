import {
  findCuratedModel,
  getModelProvider,
  type ListedModelProviderId,
} from "@sigo/model-access/contract";
import { addProviderFlowCopy } from "@sigo/model-access/headless";
import { Check, ChevronDown } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../../ui/index.ts";

export interface AddProviderConnectedStepProps {
  readonly providerId: ListedModelProviderId | null;
  readonly customDisplayName?: string | undefined;
  readonly customModels?: readonly string[] | undefined;
  readonly computerName: string;
  readonly botName?: string | undefined;
  readonly selectedModelId: string;
  readonly updatingModel?: boolean | undefined;
  readonly onChangeModel: (modelId: string) => void;
  readonly onDone: () => void;
}

/**
 * Step: `done` (`connected`) — confirmation showing the Bot and inline curated model picker
 * (`DeskAddProvider.dc.html`, Decision 0132).
 */
export function AddProviderConnectedStep({
  providerId,
  customDisplayName,
  customModels,
  computerName,
  botName,
  selectedModelId,
  updatingModel = false,
  onChangeModel,
  onDone,
}: AddProviderConnectedStepProps) {
  const provider = providerId ? getModelProvider(providerId) : null;
  const activeModel =
    providerId && provider
      ? (findCuratedModel(providerId, selectedModelId) ?? provider.models[0])
      : undefined;
  const modelDisplayName = activeModel?.displayName ?? selectedModelId;
  const listedCopy = providerId
    ? addProviderFlowCopy({
        providerId,
        computerName,
        botName,
        modelId: activeModel?.id ?? selectedModelId,
        modelDisplayName,
      })
    : null;
  const connectedSummary =
    listedCopy?.connectedSummary ??
    (botName
      ? `${customDisplayName ?? "Custom endpoint"} works on ${computerName}. ${botName} now thinks with ${modelDisplayName}.`
      : `${customDisplayName ?? "Custom endpoint"} works on ${computerName}. Bots on that computer can use it right away.`);
  const modelRowTitle = listedCopy?.modelRowTitle ?? (botName ? `Model for ${botName}` : "Model");
  const modelRowSubtitle =
    listedCopy?.modelRowSubtitle ?? `Served by ${customDisplayName ?? "custom endpoint"}.`;
  const customPickerModels = customModels && customModels.length > 0 ? customModels : [];

  return (
    <div data-slot="add-provider-connected" className="flex flex-col gap-3.5">
      <div className="flex flex-col items-center gap-2.5 pt-4.5 pb-1.5 text-center">
        <span
          aria-hidden="true"
          className="grid size-11 place-items-center rounded-capsule bg-fill-regular text-status-done"
        >
          <Check className="size-5" />
        </span>
        <p className="m-0 max-w-95 text-body leading-4.75 text-fg-muted">{connectedSummary}</p>
      </div>

      {botName && provider && provider.models.length > 0 && (
        <div className="overflow-hidden rounded-card bg-fill-regular">
          <div className="flex min-h-12 items-center gap-2.5 px-3 py-2">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-semibold text-fg">{modelRowTitle}</span>
              <span className="text-label text-fg-muted">{modelRowSubtitle}</span>
            </span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  disabled={updatingModel}
                  data-slot="add-provider-model-picker"
                  className="inline-flex h-6.5 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-surface-popover px-2.5 text-label font-medium whitespace-nowrap text-fg shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-60"
                >
                  {modelDisplayName}
                  <ChevronDown aria-hidden="true" className="size-2.5 text-fg-subtle" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup
                  value={activeModel?.id ?? selectedModelId}
                  onValueChange={onChangeModel}
                >
                  {provider.models.map((model) => (
                    <DropdownMenuRadioItem key={model.id} value={model.id} className="py-1.25">
                      <span className="flex flex-col">
                        <span>
                          {model.displayName}
                          {model.recommended ? " · Recommended" : ""}
                        </span>
                        <span className="text-label text-fg-subtle">
                          {Math.round(model.contextWindow / 1000)}k context
                          {model.priceSummary ? ` · ${model.priceSummary}` : ""}
                        </span>
                      </span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      )}

      {botName && !provider && (
        <div className="overflow-hidden rounded-card bg-fill-regular">
          <div className="flex min-h-12 items-center gap-2.5 px-3 py-2">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-semibold text-fg">{modelRowTitle}</span>
              <span className="text-label text-fg-muted">{modelRowSubtitle}</span>
            </span>
            {customPickerModels.length > 1 ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    disabled={updatingModel}
                    data-slot="add-provider-model-picker"
                    className="inline-flex h-6.5 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-surface-popover px-2.5 font-mono text-label font-medium whitespace-nowrap text-fg shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-60"
                  >
                    {selectedModelId}
                    <ChevronDown aria-hidden="true" className="size-2.5 text-fg-subtle" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuRadioGroup value={selectedModelId} onValueChange={onChangeModel}>
                    {customPickerModels.map((modelId) => (
                      <DropdownMenuRadioItem key={modelId} value={modelId}>
                        <span className="font-mono text-label">{modelId}</span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <span className="font-mono text-label text-fg">{selectedModelId}</span>
            )}
          </div>
        </div>
      )}

      <footer className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          data-slot="add-provider-done"
          onClick={onDone}
          className="inline-flex h-8 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-primary px-4 text-body font-semibold text-fg-on-primary transition-opacity outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          Done
        </button>
      </footer>
    </div>
  );
}

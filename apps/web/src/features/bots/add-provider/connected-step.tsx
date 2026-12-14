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
  readonly providerId: ListedModelProviderId;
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
  computerName,
  botName,
  selectedModelId,
  updatingModel = false,
  onChangeModel,
  onDone,
}: AddProviderConnectedStepProps) {
  const provider = getModelProvider(providerId);
  const activeModel = findCuratedModel(providerId, selectedModelId) ?? provider.models[0];
  const modelDisplayName = activeModel?.displayName ?? selectedModelId;
  const copy = addProviderFlowCopy({
    providerId,
    computerName,
    botName,
    modelId: activeModel?.id ?? selectedModelId,
    modelDisplayName,
  });

  return (
    <div data-slot="add-provider-connected" className="flex flex-col gap-3.5">
      <div className="flex flex-col items-center gap-2.5 pt-4.5 pb-1.5 text-center">
        <span
          aria-hidden="true"
          className="grid size-11 place-items-center rounded-capsule bg-fill-regular text-status-done"
        >
          <Check className="size-5" />
        </span>
        <p className="m-0 max-w-95 text-body leading-4.75 text-fg-muted">{copy.connectedSummary}</p>
      </div>

      {botName && provider.models.length > 0 && (
        <div className="overflow-hidden rounded-card bg-fill-regular">
          <div className="flex min-h-12 items-center gap-2.5 px-3 py-2">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-semibold text-fg">{copy.modelRowTitle}</span>
              <span className="text-label text-fg-muted">{copy.modelRowSubtitle}</span>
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
                    <DropdownMenuRadioItem key={model.id} value={model.id}>
                      <span className="flex flex-col">
                        <span className="font-medium">
                          {model.displayName}
                          {model.recommended ? " · Recommended" : ""}
                        </span>
                        <span className="text-caption text-fg-muted">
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

      <footer className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          data-slot="add-provider-done"
          onClick={onDone}
          className="inline-flex h-8 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-accent px-4 text-body font-semibold text-fg-on-accent transition-opacity outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          Done
        </button>
      </footer>
    </div>
  );
}

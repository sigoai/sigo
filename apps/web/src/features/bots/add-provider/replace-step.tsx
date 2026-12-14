import type { ListedModelProviderId } from "@sigo/model-access/contract";
import type { AddProviderFlowState } from "@sigo/model-access/headless";

import { AddProviderConnectStep } from "./connect-step.tsx";

export interface AddProviderReplaceStepProps {
  readonly state: AddProviderFlowState;
  readonly providerId: ListedModelProviderId;
  readonly computerName: string;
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
 * Step: `replace` — pastes a replacement API key while keeping the current key working until
 * verification passes (`DeskAddProvider.dc.html`, Decision 0132).
 */
export function AddProviderReplaceStep(props: AddProviderReplaceStepProps) {
  return (
    <div data-slot="add-provider-replace" className="flex flex-col">
      <AddProviderConnectStep {...props} />
    </div>
  );
}

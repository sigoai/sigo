import { environmentKey } from "../environment/environment-api.ts";
import { computerClient } from "../environment/environment-api.ts";
import { pinFileTargetAsPane } from "../files/file-pane-pin.ts";
import type { OpenFilePaneOptions } from "../files/file-pane-requests.ts";
import type { FilePeekTarget } from "../files/file-peek-state.ts";
import { getFilesChannelClient } from "../files/files-channel-registry.ts";
import type { useWorkbench } from "./workbench-context.ts";
import type { useWorkbenchStores } from "./workbench-stores.tsx";

// Pin a file peek target as a layout Pane from the workbench frame.

interface FilePaneInput {
  readonly target: FilePeekTarget;
  readonly chromeStore: ReturnType<typeof useWorkbenchStores>["chromeStore"];
  readonly workbench: ReturnType<typeof useWorkbench>;
  readonly desktopBridge: unknown;
  readonly stores: ReturnType<typeof useWorkbenchStores>;
  readonly cache: { fetchQuery: unknown } & object;
  readonly closeFilePeek: (restoreFocus?: boolean) => void;
  readonly options?: OpenFilePaneOptions;
  readonly knownKind?: "text" | "image" | "binary";
}

export function openFilePaneAsWorkbenchPane(input: FilePaneInput): void {
  const peekAtStart = input.chromeStore.getState().peek;
  const targetClient = computerClient(input.workbench, input.target.environmentId);
  const channelClient = getFilesChannelClient(targetClient, input.desktopBridge as never);
  void pinFileTargetAsPane({
    target: input.target,
    environmentKey: environmentKey(targetClient.target),
    workbenchTarget: () => input.stores.layoutInteractionStore.getState().filePane,
    channelClient,
    queryClient: input.cache as never,
    ...(input.knownKind && { knownKind: input.knownKind }),
    ...(input.options && { paneOptions: input.options }),
    onPinned: () => {
      if (input.chromeStore.getState().peek === peekAtStart) input.closeFilePeek(false);
    },
  });
}

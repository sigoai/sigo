import { useKeyedStore, useShallow, useStore } from "@sigo/state/react";

import type {
  FilesChannelClient,
  FilesChannelState,
  FilesTreeModel,
  FilesTreeRow,
  FilesTreeSnapshot,
  FilesTreeStoreState,
} from "../client.ts";

export { useShallow };

export function useFilesTreeState<T>(
  model: FilesTreeModel,
  selector: (state: FilesTreeStoreState) => T,
): T {
  return useStore(model.store, selector);
}

export function useFilesTreeSnapshot(model: FilesTreeModel): FilesTreeSnapshot {
  return useFilesTreeState(model, (state) => state);
}

export function useFilesTreeRow(model: FilesTreeModel, key: string): FilesTreeRow | undefined {
  return useKeyedStore(model.rows, key, (row) => row);
}

const IDLE_CHANNEL_STATE: FilesChannelState = { status: "idle", endReason: undefined };
const readIdleChannel = () => IDLE_CHANNEL_STATE;
const subscribeIdleChannel = () => () => undefined;

export function useFilesChannelState<T>(
  client: FilesChannelClient | undefined,
  selector: (state: FilesChannelState) => T,
): T {
  return useStore<FilesChannelState, T>(
    client?.store ?? {
      subscribe: client
        ? (listener) => {
            let previous = client.getState();
            return client.subscribe(() => {
              const next = client.getState();
              const old = previous;
              previous = next;
              listener(next, old);
            });
          }
        : subscribeIdleChannel,
      getState: client ? () => client.getState() : readIdleChannel,
      getInitialState: readIdleChannel,
    },
    selector,
  );
}

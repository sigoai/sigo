// Shared layout API test fixtures: recorder Computer client, query wrapper, and move-pane row
// helpers. Each suite keeps its own environment-api mock and request recorder.
import type { LayoutNode, MovePaneIntent } from "@sigo/layout/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import type { EnvironmentClient } from "../../environment/environment-api.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "../workbench-stores.tsx";

/** Mock computer client: only records coreId from requests. */
export function createRecordingComputer(requests: { coreId: unknown }[]) {
  return {
    target: { via: "local", environmentId: "env" },
    api: {
      post: (_path: string, { json }: { json: { coreId: unknown } }) => {
        requests.push({ coreId: json.coreId });
        return { json: async () => ({ version: 1, value: { spaces: [] } }) };
      },
    },
  } as unknown as EnvironmentClient;
}

export function WorkbenchFixture({ children }: { children: ReactNode }) {
  const [stores] = useState(createWorkbenchStores);
  return <WorkbenchStoresProvider stores={stores}>{children}</WorkbenchStoresProvider>;
}

export function wrapper({ children }: { children: ReactNode }) {
  const client = createTestQueryClient();
  return (
    <QueryClientProvider client={client}>
      <WorkbenchFixture>{children}</WorkbenchFixture>
    </QueryClientProvider>
  );
}

export function rowSnapshot(version: number, children: LayoutNode[]) {
  return {
    version,
    value: {
      spaces: [
        {
          id: "sp-1",
          tabs: [
            {
              id: "tb-1",
              root: {
                id: "row-1",
                type: "row",
                children,
              },
            },
          ],
        },
      ],
    },
  };
}

export function blockNode(id: string, terminal: string, weight?: number): LayoutNode {
  return {
    id,
    type: "block",
    content: { terminal },
    ...(weight !== undefined && { size: { weight } }),
  };
}

export function rowChildIds(data: {
  value?: { spaces?: { tabs?: { root?: LayoutNode }[] }[] } | null;
}) {
  return data.value?.spaces?.[0]?.tabs?.[0]?.root?.children?.map((node) => node.id) ?? [];
}

export function rowChildWeights(data: {
  value?: { spaces?: { tabs?: { root?: LayoutNode }[] }[] } | null;
}) {
  return data.value?.spaces?.[0]?.tabs?.[0]?.root?.children?.map((node) => node.size?.weight) ?? [];
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export const swapIntent: MovePaneIntent = {
  kind: "move-pane",
  id: "11111111-1111-4111-8111-111111111111",
  spaceId: "sp-1",
  tabId: "tb-1",
  paneId: "p-a",
  target: { paneId: "p-b", zone: "center" },
};

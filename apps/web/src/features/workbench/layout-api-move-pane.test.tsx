import type { LayoutNode } from "@sigo/layout/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { useLayout } from "./layout-api.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";
const requests = vi.hoisted(
  () =>
    [] as {
      coreId: unknown;
    }[],
);
vi.mock("../environment/environment-api.ts", async (original) => ({
  ...(await original<typeof import("../environment/environment-api.ts")>()),
  workbenchProof: async (client: { api: unknown }) => ({
    proof: {},
    lease: {
      client,
      api: client.api,
      session: undefined,
    },
  }),
}));
afterEach(() => {
  requests.length = 0;
});
function WorkbenchFixture({ children }: { children: ReactNode }) {
  const [stores] = useState(createWorkbenchStores);
  return <WorkbenchStoresProvider stores={stores}>{children}</WorkbenchStoresProvider>;
}

function rowSnapshot(version: number, children: LayoutNode[]) {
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
function blockNode(id: string, terminal: string, weight?: number): LayoutNode {
  return {
    id,
    type: "block",
    content: {
      terminal,
    },
    ...(weight !== undefined && {
      size: {
        weight,
      },
    }),
  };
}
function rowChildIds(data: {
  value?: {
    spaces?: {
      tabs?: {
        root?: LayoutNode;
      }[];
    }[];
  } | null;
}) {
  return data.value?.spaces?.[0]?.tabs?.[0]?.root?.children?.map((node) => node.id) ?? [];
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {
    promise,
    resolve,
    reject,
  };
}
test("non-move-pane intents do not apply speculative predictions while in flight (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  const afterClose = rowSnapshot(2, [blockNode("p-b", "t-b", 1)]);
  let serverCurrent = initial;
  const editReply = deferred<{
    snapshot: typeof afterClose;
    obsolete: boolean;
  }>();
  const target = {
    target: {
      via: "local",
      environmentId: "env-other-intent",
    },
    api: {
      post: (path: string) => {
        if (path === "/api/layout/edit")
          return {
            json: () => editReply.promise,
          };
        return {
          json: async () => serverCurrent,
        };
      },
    },
  } as unknown as EnvironmentClient;
  const queryClient = createTestQueryClient();
  const localWrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <WorkbenchFixture>{children}</WorkbenchFixture>
    </QueryClientProvider>
  );
  const { result } = renderHook(() => useLayout(target, "core-1"), {
    wrapper: localWrapper,
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));
  let closePromise!: Promise<unknown>;
  act(() => {
    closePromise = result.current.edit.mutateAsync({
      version: 1,
      intent: {
        kind: "close-pane",
        spaceId: "sp-1",
        tabId: "tb-1",
        paneId: "p-a",
        disposition: "keep",
      },
    });
  });

  // Cache stays untouched until the server answers for non-move-pane intents.
  const cachedPending = queryClient.getQueryData<{
    version?: number;
    value?: {
      spaces?: {
        tabs?: {
          root?: LayoutNode;
        }[];
      }[];
    };
  }>(["environment", "local:env-other-intent", "layout", "core-1"]);
  expect(cachedPending?.version).toBe(1);
  expect(rowChildIds(cachedPending ?? {})).toEqual(["p-a", "p-b"]);
  serverCurrent = afterClose;
  await act(async () => {
    editReply.resolve({
      snapshot: afterClose,
      obsolete: false,
    });
    await closePromise;
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(2));
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b"]);
});

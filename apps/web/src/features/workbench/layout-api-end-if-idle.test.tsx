import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import ky from "ky";
import { useState, type ReactNode } from "react";
import { expect, test } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { useLayout } from "./layout-api.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";

function wrapper({ children }: { children: ReactNode }) {
  return <Fixture>{children}</Fixture>;
}
function Fixture({ children }: { children: ReactNode }) {
  const [client] = useState(createTestQueryClient);
  const [stores] = useState(createWorkbenchStores);
  return (
    <QueryClientProvider client={client}>
      <WorkbenchStoresProvider stores={stores}>{children}</WorkbenchStoresProvider>
    </QueryClientProvider>
  );
}
function endIfIdleAgainst(status: number) {
  const target = {
    target: { via: "local", environmentId: `env-old-${status}` },
    api: {
      post: (path: string) =>
        path === "/api/layout/edit"
          ? ky.post("http://localhost/old", {
              retry: 0,
              fetch: async () => new Response("{}", { status }),
            })
          : { json: async () => ({ version: 3, value: { spaces: [] } }) },
    },
  } as unknown as EnvironmentClient;
  return renderHook(() => useLayout(target, "core-1"), { wrapper });
}
const endIfIdle = {
  version: 3,
  intent: {
    kind: "close-pane",
    spaceId: "sp",
    tabId: "tb",
    paneId: "p",
    disposition: "end-if-idle",
  },
} as const;
test("an older Sigo that rejects end-if-idle makes the client ask first", async () => {
  const { result } = endIfIdleAgainst(400);
  await waitFor(() => expect(result.current.layout.data?.version).toBe(3));
  await act(async () => {
    await expect(result.current.edit.mutateAsync(endIfIdle)).resolves.toMatchObject({
      needsConfirmation: true,
      snapshot: { version: 3 },
    });
  });
});
test("other failures of end-if-idle stay errors", async () => {
  const { result } = endIfIdleAgainst(403);
  await waitFor(() => expect(result.current.layout.data?.version).toBe(3));
  await act(async () => {
    await expect(result.current.edit.mutateAsync(endIfIdle)).rejects.toBeInstanceOf(Error);
  });
});

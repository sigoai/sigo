import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { expect, test } from "vitest";

import { useLayout } from "./layout-api.ts";
import { layoutComputer } from "./testing/layout-computer.ts";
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
  const { client } = layoutComputer({
    environmentId: `env-old-${status}`,
    read: () => ({ version: 3, value: { spaces: [] } }),
    edit: () => {
      throw new DaemonRpcError(status as StatusCode, "", "refused");
    },
  });
  return renderHook(() => useLayout(client, "core-1"), { wrapper });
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
  const { result } = endIfIdleAgainst(StatusCode.INVALID_ARGUMENT);
  await waitFor(() => expect(result.current.layout.data?.version).toBe(3));
  await act(async () => {
    await expect(result.current.edit.mutateAsync(endIfIdle)).resolves.toMatchObject({
      needsConfirmation: true,
      snapshot: { version: 3 },
    });
  });
});
test("other failures of end-if-idle stay errors", async () => {
  const { result } = endIfIdleAgainst(StatusCode.PERMISSION_DENIED);
  await waitFor(() => expect(result.current.layout.data?.version).toBe(3));
  await act(async () => {
    await expect(result.current.edit.mutateAsync(endIfIdle)).rejects.toBeInstanceOf(Error);
  });
});

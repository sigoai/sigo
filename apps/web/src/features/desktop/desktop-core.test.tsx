import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import type { CoreState } from "@sigo/environment/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { WorkbenchContext, type Workbench } from "../workbench/workbench-context.ts";
import { LocalCoreRow } from "./desktop-core.tsx";

function renderCoreCard(coreState: CoreState) {
  const read = vi.fn(() => coreState);
  const client = {
    target: { via: "local" as const, environmentId: "env-1" },
    rpc: createFakeRpcClient(read),
  } as unknown as EnvironmentClient;

  const workbench: Workbench = {
    client,
    host: true,
    environmentId: "env-1",
    local: true,
    localEnvironmentId: "env-1",
    service: undefined,
    relayAccount: undefined,
  };

  const queryClient = createTestQueryClient();

  render(
    <QueryClientProvider client={queryClient}>
      <WorkbenchContext.Provider value={workbench}>
        <LocalCoreRow />
      </WorkbenchContext.Provider>
    </QueryClientProvider>,
  );

  return { read };
}

describe("LocalCoreRow", () => {
  test("renders unreachable core state with Find again and Choose core opening CorePicker", async () => {
    const { read } = renderCoreCard({
      current: {
        source: { kind: "scanned", sockets: [] },
        state: "unreachable",
      },
      candidates: [],
    });

    const section = await screen.findByRole("region", { name: "Local core" });
    expect(
      within(section).getByText("herdr-core not found · start it, or choose another core"),
    ).toBeVisible();

    const callsBefore = read.mock.calls.length;
    fireEvent.click(within(section).getByRole("button", { name: "Find again" }));
    expect(read.mock.calls.length).toBeGreaterThan(callsBefore);

    fireEvent.click(within(section).getByRole("button", { name: "Choose core" }));
    const dialog = await screen.findByRole("dialog", { name: "Choose core" });
    expect(dialog).toBeVisible();
    expect(within(dialog).getByText(/No local herdr-core found/)).toBeVisible();
  });

  test("renders unreachable explicit HC_SOCKET state without Choose core", async () => {
    renderCoreCard({
      current: {
        source: { kind: "explicit", sockets: ["/tmp/custom.sock"] },
        state: "unreachable",
      },
      candidates: [],
    });

    const section = await screen.findByRole("region", { name: "Local core" });
    expect(within(section).getByText("custom not responding · Set by HC_SOCKET")).toBeVisible();
    expect(within(section).getByRole("button", { name: "Find again" })).toBeVisible();
    expect(within(section).queryByRole("button", { name: "Choose core" })).toBeNull();
  });

  test("renders reachable core row with Change button", async () => {
    renderCoreCard({
      current: {
        source: { kind: "scanned", sockets: ["/tmp/default.sock"] },
        state: "reachable",
        coreIds: ["core-1"],
      },
      candidates: [
        {
          socket: "/tmp/default.sock",
          state: "reachable",
          coreId: "core-1",
          terminals: 2,
        },
      ],
    });

    const section = await screen.findByRole("region", { name: "Local core" });
    expect(within(section).getByText("Local core")).toBeVisible();
    expect(within(section).getByText("Connected to Default core · 2 terminals")).toBeVisible();
    expect(within(section).getByRole("button", { name: "Change..." })).toBeVisible();
  });
});

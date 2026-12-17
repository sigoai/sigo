import { createEnvironmentProjectionStore } from "@sigo/environment/client";
import type { EnvironmentStreamEvent } from "@sigo/environment/contract";
import { useEnvironmentTabLabels, useEnvironmentTerminal } from "@sigo/environment/headless";
import { act, render, screen } from "@testing-library/react";
import { Profiler } from "react";
import { expect, test } from "vitest";

test("renders a warm projection on frame zero and isolates changes among forty mounted terminals and their tab labels", async () => {
  let push: ((event: EnvironmentStreamEvent) => void) | undefined;
  const store = createEnvironmentProjectionStore({
    transport: {
      via: "local",
      async open(signal) {
        const events = new ReadableStream<EnvironmentStreamEvent>({
          start(controller) {
            push = (event) => controller.enqueue(event);
            signal.addEventListener("abort", () => controller.close(), { once: true });
          },
        });
        return events;
      },
    },
  });
  const release = store.retain();
  const addresses = Array.from({ length: 40 }, (_, index) => `t${index}`);
  const commits = new Map<string, number>();
  const record = (id: string) => commits.set(id, (commits.get(id) ?? 0) + 1);
  const display = (address: string) => (address === "t0" ? "Renamed task" : `Task ${address}`);
  const agent = { key: "claude", name: "Claude Code", agent: true };
  const coreStatus = {
    state: "connected",
    generation: 1,
    freshness: "fresh",
    lastSyncedAt: 1000,
  } as const;

  function Pane({ address }: { address: string }) {
    const terminal = useEnvironmentTerminal(store, "core-1", address);
    return <span data-testid={address}>{terminal?.title ?? "Unavailable"}</span>;
  }

  function Tab({ address }: { address: string }) {
    const labels = useEnvironmentTabLabels(
      store,
      "core-1",
      [{ id: address, panes: [address] }],
      undefined,
    );
    return <span data-testid={`tab-${address}`}>{labels[0]}</span>;
  }

  try {
    await act(async () => {
      push?.({
        kind: "snapshot",
        generation: 1,
        revision: 1,
        reason: "initial",
        localCore: coreStatus,
        machines: [],
        directory: {
          environmentId: "env-scale",
          name: "Computer",
          freshness: "fresh",
          cores: [
            {
              coreId: "core-1",
              name: "Default core",
              freshness: "fresh",
              terminals: addresses.map((address) => ({
                terminalId: address,
                name: null,
                title: `Task ${address}`,
                state: "live",
                program: agent,
              })),
            },
          ],
        },
      });
    });

    render(
      <>
        {addresses.map((address) => (
          <div key={address}>
            <Profiler id={address} onRender={record}>
              <Pane address={address} />
            </Profiler>
            <Profiler id={`tab-${address}`} onRender={record}>
              <Tab address={address} />
            </Profiler>
          </div>
        ))}
      </>,
    );

    for (const address of addresses) {
      expect(screen.getByTestId(address)).toHaveTextContent(`Task ${address}`);
      expect(screen.getByTestId(`tab-${address}`)).toHaveTextContent(`Task ${address}`);
    }
    commits.clear();

    await act(async () => {
      push?.({
        kind: "delta",
        generation: 1,
        revision: 2,
        coreId: "core-1",
        upserts: [
          {
            terminalId: "t0",
            name: null,
            title: "Renamed task",
            cwd: "/project",
            state: "live",
            program: agent,
          },
        ],
      });
    });
    for (const address of addresses) {
      expect(screen.getByTestId(address)).toHaveTextContent(display(address));
      expect(screen.getByTestId(`tab-${address}`)).toHaveTextContent(display(address));
    }
    expect([...commits]).toEqual([
      ["t0", 1],
      ["tab-t0", 1],
    ]);
  } finally {
    release();
    store.dispose();
  }
});

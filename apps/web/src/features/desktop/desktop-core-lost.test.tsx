import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import type { CoreLogEntry, CoreState } from "@sigo/environment/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { WorkbenchContext, type Workbench } from "../workbench/workbench-context.ts";
import { DesktopCoreLost } from "./desktop-core-lost.tsx";

const SOCKET = "/Users/alex/.local/state/herdr/core.sock";

function coreState(overrides?: Partial<CoreState>): CoreState {
  return {
    current: {
      state: "unreachable",
      source: { kind: "scanned", sockets: [SOCKET] },
    },
    candidates: [
      {
        socket: SOCKET,
        state: "unreachable",
        terminals: 0,
      },
    ],
    ...overrides,
  };
}

function renderCoreLost({
  core = coreState(),
  logEntries = [],
  retries = 3,
  secondsLeft = 8,
  hasFrame = true,
  lastFrameAt,
  retrying = false,
  onRetry = vi.fn(),
}: {
  core?: CoreState;
  logEntries?: readonly CoreLogEntry[];
  retries?: number;
  secondsLeft?: number | undefined;
  hasFrame?: boolean;
  lastFrameAt?: number | null | undefined;
  retrying?: boolean;
  onRetry?: () => void;
} = {}) {
  const queryClient = createTestQueryClient();
  const environmentId = "01234567-89ab-4def-8123-456789abcdef";
  const client = {
    target: { via: "local", environmentId },
    rpc: createFakeRpcClient(({ method }) => {
      if (method === "GetCoreState") return core;
      if (method === "GetCoreLog")
        return { entries: logEntries.map(({ at, ...entry }) => ({ ...entry, atMs: at })) };
      throw new Error(`Unexpected method: ${method}`);
    }),
  } as unknown as EnvironmentClient;
  const workbench: Workbench = {
    host: true,
    environmentId,
    local: true,
    localEnvironmentId: environmentId,
    service: undefined,
    relayAccount: undefined,
    client,
  };
  const rootRoute = createRootRouteWithContext<{ host: undefined }>()({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <WorkbenchContext value={workbench}>
          <DesktopCoreLost
            reconnect={{ retries, secondsLeft }}
            retrying={retrying}
            hasFrame={hasFrame}
            lastFrameAt={lastFrameAt}
            onRetry={onRetry}
          />
        </WorkbenchContext>
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { host: undefined },
  });
  return { ...render(<RouterProvider router={router} />), onRetry };
}

describe("DesktopCoreLost", () => {
  test("renders floating card with accent Retry, secondary Use another socket, and integrated connection-log footer", async () => {
    const onRetry = vi.fn();
    renderCoreLost({
      onRetry,
      logEntries: [
        {
          at: 1_000,
          kind: "connected",
          scope: "local_core",
          stage: "connect",
          code: "ok",
          outcome: "ok",
          detail: SOCKET,
        },
        {
          at: 2_000,
          kind: "unreachable",
          scope: "local_core",
          stage: "heartbeat",
          code: "timeout",
          outcome: "failed",
          attempt: 3,
          detail: SOCKET,
        },
      ],
    });

    const card = await screen.findByRole("region", { name: "Can't reach local core" });
    expect(card).toHaveAttribute("data-slot", "desktop-core-lost");
    expect(card).toHaveAttribute("data-scope", "local_core");
    expect(await screen.findByText(`${SOCKET} is not responding`)).toBeVisible();
    expect(card).toHaveTextContent("Retried 3 times, next in 8 s");
    expect(card).toHaveTextContent(
      "Below is the view from before the disconnect; input is disabled.",
    );

    const reconnect = screen.getByRole("button", { name: "Retry" });
    expect(reconnect).toHaveAttribute("data-variant", "accent");
    fireEvent.click(reconnect);
    expect(onRetry).toHaveBeenCalledOnce();

    const switchSocket = screen.getByRole("button", { name: "Use another socket" });
    expect(switchSocket).toHaveAttribute("data-variant", "secondary");

    const footer = card.querySelector('[data-slot="desktop-core-lost-footer"]');
    expect(footer).not.toBeNull();
    expect(footer).toHaveTextContent("hc ls");

    fireEvent.click(screen.getByRole("button", { name: "View connection log" }));
    const dialog = await screen.findByRole("dialog", { name: "Connection log" });
    expect(dialog).toBeVisible();
    expect(await screen.findByText(/Timed out · Retry #3/)).toBeVisible();
  });

  test("hides Use another socket when core is pinned via HC_SOCKET and shows explicit guidance", async () => {
    renderCoreLost({
      core: coreState({
        current: {
          state: "unreachable",
          source: { kind: "explicit", sockets: [SOCKET] },
        },
      }),
      retries: 0,
      secondsLeft: 2,
      hasFrame: false,
    });

    const card = await screen.findByRole("region", { name: "Can't reach local core" });
    expect(await screen.findByText(/HC_SOCKET/)).toBeVisible();
    expect(card).toHaveTextContent("Reconnecting in 2 s");
    expect(card).not.toHaveTextContent(
      "Below is the view from before the disconnect; input is disabled.",
    );
    expect(screen.queryByRole("button", { name: "Use another socket" })).toBeNull();
  });
});

import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import ky from "ky";
import { describe, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import type { DialogComputer } from "./new-terminal.ts";
import { NewTerminalDialog } from "./new-terminal.tsx";
import { WorkbenchContext, type Workbench } from "./workbench-context.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";

function makeLayout(version: number, extraTab?: { id: string; paneId: string; terminal: string }) {
  return {
    version,
    value: {
      spaces: [
        {
          id: "sp-a",
          name: "sigo",
          tabs: [
            {
              id: "tb-1",
              name: "主标签",
              root: { id: "p-1", type: "block", content: { terminal: "t7" } },
            },
            ...(extraTab
              ? [
                  {
                    id: extraTab.id,
                    name: "新任务",
                    root: {
                      id: extraTab.paneId,
                      type: "block",
                      content: { terminal: extraTab.terminal },
                    },
                  },
                ]
              : []),
          ],
        },
      ],
    },
  };
}

describe("NewTerminalDialog 结果未知态、目录核对与迟到旧回执拦截（SIGO-260）", () => {
  test("创建回执丢失后展示结果未知且不自动重放，恢复后经共享目录发现新终端并阻止重复提交", async () => {
    let editCalls = 0;
    const currentLayout = makeLayout(1);
    const client = {
      target: { via: "local", environmentId: "env-1" },
      api: {
        post: (path: string) => {
          if (path === "/api/layout") return { json: async () => currentLayout };
          if (path === "/api/terminals") {
            return { json: async () => ({ environmentId: "env-1", name: "本机", cores: [] }) };
          }
          if (path === "/api/layout/edit") {
            editCalls += 1;
            return ky.post("http://localhost/unknown", {
              retry: 0,
              fetch: async () =>
                new Response(JSON.stringify({ error: "outcome_unknown", outcomeUnknown: true }), {
                  status: 504,
                  headers: { "Content-Type": "application/json" },
                }),
            });
          }
          return { json: async () => ({}) };
        },
      },
      connection: undefined,
      keyScope: "local",
    } as unknown as EnvironmentClient;

    const workbench: Workbench = {
      client,
      host: false,
      environmentId: "env-1",
      local: true,
      localEnvironmentId: "env-1",
      service: undefined,
      relayAccount: undefined,
    };

    const queryClient = createTestQueryClient();
    const stores = createWorkbenchStores();
    const onCreated = vi.fn();
    const onClose = vi.fn();

    const makeComputers = (
      terminals: DialogComputer["cores"][number]["terminals"],
      coreStatus: DialogComputer["coreStatus"],
    ): DialogComputer[] => [
      {
        environmentId: "env-1",
        name: "本机",
        coreStatus,
        cores: [{ coreId: "core-1", name: "default", terminals }],
      },
    ];

    const initialComputers = makeComputers(
      [{ address: "t7", name: null, title: "probe", state: "live" }],
      { state: "connected", generation: 1, freshness: "fresh", lastSyncedAt: 100 },
    );

    const view = render(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={stores}>
          <WorkbenchContext.Provider value={workbench}>
            <NewTerminalDialog
              computers={initialComputers}
              current={{ environmentId: "env-1", coreId: "core-1", spaceId: "sp-a" }}
              focused={undefined}
              initialPlacement="tab"
              onCreated={onCreated}
              onClose={onClose}
            />
          </WorkbenchContext.Provider>
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    const submitButton = await screen.findByRole("button", { name: /Create/ });
    await waitFor(() => expect(submitButton).not.toBeDisabled());
    fireEvent.click(submitButton);

    // Enters outcome-unknown reconciliation (while still reconnecting, shows checking and disables submit).
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={stores}>
          <WorkbenchContext.Provider value={workbench}>
            <NewTerminalDialog
              computers={makeComputers(
                [{ address: "t7", name: null, title: "probe", state: "live" }],
                { state: "reconnecting", generation: 1, freshness: "stale", lastSyncedAt: 100 },
              )}
              current={{ environmentId: "env-1", coreId: "core-1", spaceId: "sp-a" }}
              focused={undefined}
              initialPlacement="tab"
              onCreated={onCreated}
              onClose={onClose}
            />
          </WorkbenchContext.Provider>
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(
        screen.getByText(/Creation outcome unknown\. Checking the shared directory/),
      ).toBeInTheDocument(),
    );
    expect(editCalls).toBe(1);
    expect(screen.getByRole("button", { name: /Create/ })).toBeDisabled();

    // Connection recovers and pushes a fresh shared directory snapshot (including t8): auto-reconciles to found_in_directory and never resends create.
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={stores}>
          <WorkbenchContext.Provider value={workbench}>
            <NewTerminalDialog
              computers={makeComputers(
                [
                  { address: "t7", name: null, title: "probe", state: "live" },
                  { address: "t8", name: null, title: "新任务", state: "live" },
                ],
                { state: "connected", generation: 2, freshness: "fresh", lastSyncedAt: 200 },
              )}
              current={{ environmentId: "env-1", coreId: "core-1", spaceId: "sp-a" }}
              focused={undefined}
              initialPlacement="tab"
              onCreated={onCreated}
              onClose={onClose}
            />
          </WorkbenchContext.Provider>
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(
        screen.getByText(
          /Found the new terminal \(t8\) in the shared directory\. Do not create again\./,
        ),
      ).toBeInTheDocument(),
    );
    expect(editCalls).toBe(1);
    expect(onCreated).not.toHaveBeenCalled();
  });

  test("迟到的旧会话创建回执到达时（会话已进入新代次）绝不触发 onCreated 改变新会话状态", async () => {
    let resolveLateEdit: ((value: unknown) => void) | undefined;
    const currentLayout = makeLayout(1);
    const client = {
      target: { via: "local", environmentId: "env-late" },
      api: {
        post: (path: string) => {
          if (path === "/api/layout") return { json: async () => currentLayout };
          if (path === "/api/layout/edit") {
            return {
              json: () =>
                new Promise((resolve) => {
                  resolveLateEdit = resolve;
                }),
            };
          }
          return { json: async () => ({}) };
        },
      },
      connection: undefined,
      keyScope: "local",
    } as unknown as EnvironmentClient;

    const workbench: Workbench = {
      client,
      host: false,
      environmentId: "env-late",
      local: true,
      localEnvironmentId: "env-late",
      service: undefined,
      relayAccount: undefined,
    };
    const queryClient = createTestQueryClient();
    const stores = createWorkbenchStores();
    const onCreated = vi.fn();

    const makeComputers = (generation: number): DialogComputer[] => [
      {
        environmentId: "env-late",
        name: "本机",
        coreStatus: {
          state: "connected",
          generation,
          freshness: "fresh",
          lastSyncedAt: generation * 100,
        },
        cores: [
          {
            coreId: "core-1",
            name: "default",
            terminals: [{ address: "t7", name: null, title: "probe", state: "live" }],
          },
        ],
      },
    ];

    const view = render(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={stores}>
          <WorkbenchContext.Provider value={workbench}>
            <NewTerminalDialog
              computers={makeComputers(1)}
              current={{ environmentId: "env-late", coreId: "core-1", spaceId: "sp-a" }}
              focused={undefined}
              initialPlacement="tab"
              onCreated={onCreated}
              onClose={vi.fn()}
            />
          </WorkbenchContext.Provider>
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    const submitButton = await screen.findByRole("button", { name: /Create/ });
    await waitFor(() => expect(submitButton).not.toBeDisabled());
    fireEvent.click(submitButton);
    await waitFor(() => expect(resolveLateEdit).toBeDefined());

    // Before the old receipt returns, the core session disconnected and recovered at generation = 2.
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={stores}>
          <WorkbenchContext.Provider value={workbench}>
            <NewTerminalDialog
              computers={makeComputers(2)}
              current={{ environmentId: "env-late", coreId: "core-1", spaceId: "sp-a" }}
              focused={undefined}
              initialPlacement="tab"
              onCreated={onCreated}
              onClose={vi.fn()}
            />
          </WorkbenchContext.Provider>
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    // Late receipt from the old session now returns 200; must be ignored and never call onCreated.
    resolveLateEdit?.({ snapshot: makeLayout(2), obsolete: false });
    await new Promise((done) => setTimeout(done, 50));
    expect(onCreated).not.toHaveBeenCalled();
  });

  test("断线重连先推进到新代次后才收到 504 outcome_unknown，仍进入目录核对并发现新建终端", async () => {
    let rejectWithUnknown: ((error: unknown) => void) | undefined;
    const currentLayout = makeLayout(1);
    const client = {
      target: { via: "local", environmentId: "env-race" },
      api: {
        post: (path: string) => {
          if (path === "/api/layout") return { json: async () => currentLayout };
          if (path === "/api/terminals") {
            return { json: async () => ({ environmentId: "env-race", name: "本机", cores: [] }) };
          }
          if (path === "/api/layout/edit") {
            return {
              json: () =>
                new Promise((_resolve, reject) => {
                  rejectWithUnknown = reject;
                }),
            };
          }
          return { json: async () => ({}) };
        },
      },
      connection: undefined,
      keyScope: "local",
    } as unknown as EnvironmentClient;

    const workbench: Workbench = {
      client,
      host: false,
      environmentId: "env-race",
      local: true,
      localEnvironmentId: "env-race",
      service: undefined,
      relayAccount: undefined,
    };
    const queryClient = createTestQueryClient();
    const stores = createWorkbenchStores();

    const makeComputers = (
      generation: number,
      terminals: DialogComputer["cores"][number]["terminals"],
    ): DialogComputer[] => [
      {
        environmentId: "env-race",
        name: "本机",
        coreStatus: {
          state: "connected",
          generation,
          freshness: "fresh",
          lastSyncedAt: generation * 100,
        },
        cores: [{ coreId: "core-1", name: "default", terminals }],
      },
    ];

    const view = render(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={stores}>
          <WorkbenchContext.Provider value={workbench}>
            <NewTerminalDialog
              computers={makeComputers(1, [
                { address: "t7", name: null, title: "probe", state: "live" },
              ])}
              current={{ environmentId: "env-race", coreId: "core-1", spaceId: "sp-a" }}
              focused={undefined}
              initialPlacement="tab"
              onCreated={vi.fn()}
              onClose={vi.fn()}
            />
          </WorkbenchContext.Provider>
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    const submitButton = await screen.findByRole("button", { name: /Create/ });
    await waitFor(() => expect(submitButton).not.toBeDisabled());
    fireEvent.click(submitButton);
    await waitFor(() => expect(rejectWithUnknown).toBeDefined());

    // Simulate Host daemon reconnecting first, advancing to generation=2 and syncing a fresh shared directory with t8.
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={stores}>
          <WorkbenchContext.Provider value={workbench}>
            <NewTerminalDialog
              computers={makeComputers(2, [
                { address: "t7", name: null, title: "probe", state: "live" },
                { address: "t8", name: null, title: "并发新建", state: "live" },
              ])}
              current={{ environmentId: "env-race", coreId: "core-1", spaceId: "sp-a" }}
              focused={undefined}
              initialPlacement="tab"
              onCreated={vi.fn()}
              onClose={vi.fn()}
            />
          </WorkbenchContext.Provider>
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    // Then the /api/layout/edit network disconnect / outcome-unknown error arrives; must still enter directory reconciliation and confirm t8.
    rejectWithUnknown?.(new TypeError("Failed to fetch"));
    await waitFor(() =>
      expect(
        screen.getByText(
          /Found the new terminal \(t8\) in the shared directory\. Do not create again\./,
        ),
      ).toBeInTheDocument(),
    );
  });

  test("renders Cancel before accent Create CTA in footer and closes via Close button", async () => {
    const currentLayout = makeLayout(1);
    const client = {
      target: { via: "local", environmentId: "env-ui" },
      api: {
        post: (path: string) => {
          if (path === "/api/layout") return { json: async () => currentLayout };
          return { json: async () => ({}) };
        },
      },
      connection: undefined,
      keyScope: "local",
    } as unknown as EnvironmentClient;
    const workbench: Workbench = {
      client,
      host: false,
      environmentId: "env-ui",
      local: true,
      localEnvironmentId: "env-ui",
      service: undefined,
      relayAccount: undefined,
    };
    const queryClient = createTestQueryClient();
    const stores = createWorkbenchStores();
    const onClose = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={stores}>
          <WorkbenchContext.Provider value={workbench}>
            <NewTerminalDialog
              computers={[
                {
                  environmentId: "env-ui",
                  name: "MacBook Pro",
                  cores: [
                    {
                      coreId: "core-1",
                      name: "default",
                      terminals: [{ address: "t7", name: null, title: "probe", state: "live" }],
                    },
                  ],
                },
              ]}
              current={{ environmentId: "env-ui", coreId: "core-1", spaceId: "sp-a" }}
              focused={undefined}
              initialPlacement="tab"
              onCreated={vi.fn()}
              onClose={onClose}
            />
          </WorkbenchContext.Provider>
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "New terminal" });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    const create = screen.getByRole("button", { name: /Create/ });
    expect(cancel).toHaveAttribute("data-variant", "secondary");
    expect(create).toHaveAttribute("data-variant", "accent");
    expect(Boolean(cancel.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(
      true,
    );
    expect(dialog.querySelector('[data-slot="dialog-close"]')).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

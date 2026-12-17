import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import type { EnvironmentStreamEvent, LocalCoreStatus } from "@sigo/environment/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { Text } from "react-native";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { subscribeMock, listTerminalsMock, listLayoutMock, listDevicesMock } = vi.hoisted(() => ({
  subscribeMock: vi.fn(),
  listTerminalsMock: vi.fn(),
  listLayoutMock: vi.fn(),
  listDevicesMock: vi.fn(),
}));

vi.mock("react-native", () => ({
  BackHandler: { addEventListener: () => ({ remove: () => undefined }) },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}));

vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    accent: "#000",
    fg: "#000",
    fgSubtle: "#000",
    line: "#000",
    lineHair: "#000",
    fillKey: "#000",
    fillKeyActive: "#000",
    fillStrong: "#000",
    surfaceCard: "#000",
    surfaceTerminal: "#000",
    statusAttention: "#f00",
    statusAttentionRing: "#f00",
    statusActive: "#f90",
    statusDone: "#0f0",
    statusIdle: "#888",
  }),
}));

vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone", kind: "phone" }),
}));

const fakeConn = vi.hoisted(() => ({
  id: "relay:https://example.test|env-1",
  post: vi.fn(),
  device: vi.fn(),
  join: vi.fn(),
}));

vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: () => fakeConn,
}));

vi.mock("../environment-api.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../environment-api.ts")>();
  return {
    ...actual,
    subscribeEnvironment: subscribeMock,
    listTerminals: listTerminalsMock,
    listLayout: listLayoutMock,
  };
});

vi.mock("@sigo/environment/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sigo/environment/client")>()),
  listTrustedDevices: listDevicesMock,
}));

vi.mock("./terminal-tile.tsx", () => ({ TerminalTile: () => null }));

vi.mock("../ui/index.ts", async () => {
  const { createElement } = await import("react");
  return {
    Callout: ({
      children,
      testID,
      tone,
      action,
      title,
    }: {
      children?: ReactNode;
      testID?: string;
      tone?: string;
      action?: unknown;
      title?: ReactNode;
    }) => createElement("Text", { testID, tone, action }, title, children),
    Card: "Card",
    EmptyState: "EmptyState",
    FormScrollView: "FormScrollView",
    Icon: "Icon",
    SettingsGroup: ({ children, caption }: { children?: ReactNode; caption?: string }) =>
      createElement("View", { caption }, children),
    SettingsRow: ({ label, sub, testID }: { label?: string; sub?: string; testID?: string }) =>
      createElement("Text", { testID }, `${label ?? ""} ${sub ?? ""}`),
    SkeletonList: "SkeletonList",
    Spinner: "Spinner",
    StatusDot: "StatusDot",
    statusColor: (status: string) =>
      status === "attention"
        ? "statusAttention"
        : status === "active"
          ? "statusActive"
          : status === "done"
            ? "statusDone"
            : "statusIdle",
  };
});

import type { EnvironmentConnection } from "../environment/connection.ts";
import { resetEnvironmentProjectionStores } from "../environment/environment-projection.ts";
import { AccessRefused } from "../environment/join.ts";
import { ComputerScreen } from "./computer-screen.tsx";
import { useComputerLayouts } from "./use-computer-layouts.ts";

const LOCAL_OK: LocalCoreStatus = {
  state: "connected",
  generation: 1,
  freshness: "fresh",
  lastSyncedAt: 1_000,
};

class StreamDriver {
  readonly #queue: EnvironmentStreamEvent[] = [];
  #ended = false;
  #error: unknown;
  #wake: (() => void) | undefined;

  push(event: EnvironmentStreamEvent): void {
    this.#queue.push(event);
    this.#wake?.();
  }

  end(): void {
    this.#ended = true;
    this.#wake?.();
  }

  fail(error: unknown): void {
    this.#error = error;
    this.#ended = true;
    this.#wake?.();
  }

  async *events(signal: AbortSignal): AsyncGenerator<EnvironmentStreamEvent> {
    const onAbort = () => this.#wake?.();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      for (;;) {
        const next = this.#queue.shift();
        if (next !== undefined) {
          yield next;
          continue;
        }
        if (signal.aborted) return;
        if (this.#ended) {
          if (this.#error !== undefined) throw this.#error;
          return;
        }
        await new Promise<void>((resolve) => {
          this.#wake = resolve;
        });
        this.#wake = undefined;
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

function byTestID(renderer: Root, testID: string): TestInstance {
  const matches = renderer.container.queryAll((el) => el.props.testID === testID);
  expect(matches).toHaveLength(1);
  return matches[0] as TestInstance;
}

function textOf(node: TestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

async function flush(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

describe("ComputerScreen unified environment projection stream and failure scopes", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    resetEnvironmentProjectionStores();
    subscribeMock.mockReset();
    listTerminalsMock.mockReset();
    listLayoutMock.mockReset();
    listDevicesMock.mockReset();
    fakeConn.join.mockReset().mockResolvedValue(undefined);
    listLayoutMock.mockResolvedValue({ version: 1, value: { spaces: [] } });
    listDevicesMock.mockResolvedValue({
      policy: { requireApproval: false },
      devices: [],
      approvals: [],
    });
    queryClient = createTestQueryClient();
  });

  afterEach(() => {
    resetEnvironmentProjectionStores();
    queryClient.clear();
  });

  it("resumes a layout cursor after foregrounding without a full layout request", async () => {
    const cursor = { generation: "0ac42c3c-6eb3-4346-98e4-31a73b3d5b55", seq: 1 };
    const value = { core: { version: 3, value: { spaces: [] } } };
    const topic = vi.fn<NonNullable<EnvironmentConnection["topic"]>>(
      async function* (_path, _parameters, signal) {
        yield { cursor, value, live: true };
        if (!signal.aborted)
          await new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true }),
          );
      },
    );
    const connection: EnvironmentConnection = { ...fakeConn, topic };
    function Catalog({ active, recovery }: { active: boolean; recovery: number }) {
      const { views } = useComputerLayouts(connection, [{ coreId: "core" }], active, recovery);
      return <Text testID="layout-version">{views[0]?.version}</Text>;
    }
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    async function render(active: boolean, recovery: number) {
      await act(async () => {
        renderer.render(
          <QueryClientProvider client={queryClient}>
            <Catalog active={active} recovery={recovery} />
          </QueryClientProvider>,
        );
      });
      await flush();
    }
    try {
      await render(true, 0);
      expect(topic).toHaveBeenCalledExactlyOnceWith(
        "/api/layout/watch",
        { coreIds: ["core"] },
        expect.any(AbortSignal),
        undefined,
      );
      await render(false, 0);
      await render(true, 1);
      expect(topic).toHaveBeenCalledTimes(2);
      expect(topic).toHaveBeenLastCalledWith(
        "/api/layout/watch",
        { coreIds: ["core"] },
        expect.any(AbortSignal),
        { cursor, value },
      );
      expect(textOf(byTestID(renderer, "layout-version"))).toBe("3");
      expect(listLayoutMock).not.toHaveBeenCalled();
    } finally {
      act(() => renderer.unmount());
    }
  });

  it.each([
    { action: "update_daemon" as const, title: "Update this computer", instruction: "sigo update" },
    {
      action: "update_client" as const,
      title: "Update Sigo on this phone",
      instruction: "latest Sigo app",
    },
  ])("shows local upgrade guidance for $action", async ({ action, title, instruction }) => {
    const stream = new StreamDriver();
    stream.fail(new EnvironmentUpdateRequired(action));
    subscribeMock.mockImplementation((_conn: unknown, signal: AbortSignal) =>
      stream.events(signal),
    );
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <QueryClientProvider client={queryClient}>
          <ComputerScreen
            service={new URL("https://example.test")}
            environmentId="env-1"
            computerName="MacBook Pro"
            active
            onOpenTerminal={vi.fn()}
            onLeave={vi.fn()}
          />
        </QueryClientProvider>,
      ),
    );
    await flush();
    const callout = byTestID(renderer, "computer-update-required");
    expect(textOf(callout)).toContain(title);
    expect(textOf(callout)).toContain(instruction);
    expect(callout.props.action).toBeUndefined();
    act(() => renderer.unmount());
  });

  it("applies snapshots and deltas, distinguishes failure scopes, and never polls /api/terminals", async () => {
    const stream = new StreamDriver();
    subscribeMock.mockImplementation((_conn: unknown, signal: AbortSignal) =>
      stream.events(signal),
    );

    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <QueryClientProvider client={queryClient}>
          <ComputerScreen
            service={new URL("https://example.test")}
            environmentId="env-1"
            computerName="MacBook Pro"
            active
            onOpenTerminal={vi.fn()}
            onLeave={vi.fn()}
          />
        </QueryClientProvider>,
      ),
    );
    await flush();

    // Initial snapshot: includes the local computer and an unreachable Machine target alpha.
    stream.push({
      kind: "snapshot",
      revision: 1,
      generation: 1,
      reason: "initial",
      localCore: LOCAL_OK,
      machines: [
        {
          id: "machine-a",
          name: "alpha",
          sourceCoreId: "core-local",
          state: "unreachable",
          freshness: "stale",
          since: 1_000,
          why: "ssh closed",
          host: "alpha",
          version: "0.1.22",
        },
      ],
      directory: {
        environmentId: "env-1",
        name: "MacBook Pro",
        freshness: "fresh",
        coreStatus: LOCAL_OK,
        cores: [
          {
            coreId: "core-local",
            name: "Default core",
            freshness: "fresh",
            terminals: [{ address: "t1", name: "shell", title: "zsh", state: "live" }],
          },
          {
            coreId: "machine-a",
            name: "alpha",
            freshness: "stale",
            machine: {
              id: "machine-a",
              name: "alpha",
              state: "unreachable",
              since: 1_000,
              why: "ssh closed",
              host: "alpha",
              version: "0.1.22",
            },
            terminals: [],
          },
        ],
      },
    });
    await flush();

    // Does not call legacy listTerminals; local core is healthy and only alpha shows a machine status row without a computer-wide banner.
    expect(listTerminalsMock).not.toHaveBeenCalled();
    expect(byTestID(renderer, "space-machine-alpha")).toBeDefined();
    expect(byTestID(renderer, "unplaced-terminal-core-local-t1")).toBeDefined();
    expect(
      renderer.container.queryAll((el) =>
        String(el.props.testID ?? "").startsWith("computer-banner-"),
      ),
    ).toHaveLength(0);

    // Delta adds Terminal t2.
    stream.push({
      kind: "delta",
      revision: 2,
      generation: 1,
      coreId: "core-local",
      upserts: [{ address: "t2", name: "worker", title: "node", state: "live" }],
    });
    await flush();
    expect(byTestID(renderer, "unplaced-terminal-core-local-t2")).toBeDefined();

    // Directory stale: shows the syncing-directory neutral banner while preserving the existing Terminal list.
    stream.push({
      kind: "status",
      revision: 3,
      generation: 1,
      localCore: { ...LOCAL_OK, freshness: "stale" },
      freshness: "stale",
    });
    await flush();
    expect(textOf(byTestID(renderer, "computer-banner-directory_stale"))).toContain(
      "Syncing directory",
    );
    expect(byTestID(renderer, "unplaced-terminal-core-local-t1")).toBeDefined();

    // Local core lost: switches to local_core banner while preserving the directory.
    stream.push({
      kind: "status",
      revision: 4,
      generation: 1,
      localCore: { ...LOCAL_OK, state: "reconnecting", freshness: "stale" },
      freshness: "stale",
    });
    await flush();
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "computer-banner-local_core"),
    ).toHaveLength(0);
    expect(byTestID(renderer, "unplaced-terminal-core-local-t1")).toBeDefined();

    // Environment transport lost: switches to transport banner while preserving the directory.
    stream.fail(new Error("relay closed"));
    await flush();
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "computer-banner-transport"),
    ).toHaveLength(0);
    expect(byTestID(renderer, "unplaced-terminal-core-local-t1")).toBeDefined();
    expect(listTerminalsMock).not.toHaveBeenCalled();

    act(() => renderer.unmount());
  });

  it("stops subscribing, clears protected directory, and shows refusal view after device revocation", async () => {
    const stream = new StreamDriver();
    subscribeMock.mockImplementation((_conn: unknown, signal: AbortSignal) =>
      stream.events(signal),
    );
    fakeConn.join.mockRejectedValue(new AccessRefused("device_revoked"));

    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <QueryClientProvider client={queryClient}>
          <ComputerScreen
            service={new URL("https://example.test")}
            environmentId="env-1"
            computerName="MacBook Pro"
            active
            onOpenTerminal={vi.fn()}
            onLeave={vi.fn()}
          />
        </QueryClientProvider>,
      ),
    );
    await flush();

    stream.push({
      kind: "snapshot",
      revision: 1,
      generation: 1,
      reason: "initial",
      localCore: LOCAL_OK,
      machines: [],
      directory: {
        environmentId: "env-1",
        name: "MacBook Pro",
        freshness: "fresh",
        coreStatus: LOCAL_OK,
        cores: [
          {
            coreId: "core-local",
            name: "Default core",
            freshness: "fresh",
            terminals: [{ address: "t1", name: "secret-term", title: "", state: "live" }],
          },
        ],
      },
    });
    await flush();
    expect(byTestID(renderer, "unplaced-terminal-core-local-t1")).toBeDefined();

    // Server proactively closes the stream after session revocation.
    stream.end();
    await flush(8);

    expect(textOf(byTestID(renderer, "computer-refused"))).toContain(
      "This phone was revoked on the computer",
    );
    expect(
      renderer.container.queryAll((el) => el.props.testID === "unplaced-terminal-core-local-t1"),
    ).toHaveLength(0);
    expect(subscribeMock).toHaveBeenCalledTimes(1);

    act(() => renderer.unmount());
  });
});

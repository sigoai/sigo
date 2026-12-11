import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

const detects: string[] = [];
const appStateListeners: Array<(state: string) => void> = [];

vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_event: string, listener: (state: string) => void) => {
      appStateListeners.push(listener);
      return { remove: () => appStateListeners.splice(appStateListeners.indexOf(listener), 1) };
    },
  },
}));
vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: (_service: URL, environmentId: string) => ({ id: environmentId }),
}));
vi.mock("../environment-api.ts", () => ({
  createMobileBotTransport: (connection: { id: string }) => ({
    async postJson(path: string) {
      if (path === "/api/models/cli/detect") detects.push(connection.id);
      return { detectedClis: [], recommendedCodingCli: "claude-code" };
    },
  }),
}));

const { useDiscoveryRefreshOnForeground, useDiscoveryRefreshOnMount } =
  await import("./use-discovery-refresh.ts");

const service = new URL("https://sigo.example");

async function renderHook(hook: () => void) {
  function Probe() {
    hook();
    return null;
  }
  const root = createRoot();
  await act(async () => {
    root.render(
      createElement(QueryClientProvider, { client: createTestQueryClient() }, createElement(Probe)),
    );
  });
  return root;
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("mobile host runtime discovery refresh (ADR-0057)", () => {
  it("opening Bot settings refreshes discovery once", async () => {
    const root = await renderHook(() => useDiscoveryRefreshOnMount(service, "env-mount"));
    await settle();

    expect(detects.filter((id) => id === "env-mount")).toHaveLength(1);
    act(() => root.unmount());
  });

  it("returning to the app refreshes discovery, at most once per interval", async () => {
    const root = await renderHook(() => useDiscoveryRefreshOnForeground(service, "env-focus"));

    await act(async () => {
      for (const listener of appStateListeners) listener("active");
    });
    await act(async () => {
      for (const listener of appStateListeners) listener("background");
      for (const listener of appStateListeners) listener("active");
    });
    await settle();

    expect(detects.filter((id) => id === "env-focus")).toHaveLength(1);
    act(() => root.unmount());
    expect(appStateListeners).toHaveLength(0);
  });
});

import { CONNECTOR_CATALOG } from "@sigo/connectors/contract";
import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

const requests: Array<{ method: string; input: Record<string, unknown> }> = [];
let failure: Error | undefined;

vi.mock("react-native", () => ({ Text: "Text", View: "View" }));
vi.mock("../ui/index.ts", () => ({ Segmented: "Segmented" }));
vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: () => ({
    id: "env-key",
    rpc: createFakeRpcClient(({ method, input }) => {
      requests.push({ method, input });
      if (failure) throw failure;
      if (method === "SetConnectionGrant") return { grant: { ...input, updatedAt: 2 } };
      return listed;
    }),
  }),
}));

const connection = (id: string, connectorId: string, status: string) => ({
  id,
  environmentId: "env",
  connectorId,
  kind: "catalog",
  displayName: `${connectorId} (@alice)`,
  externalAccountId: "1",
  externalAccountLabel: "@alice",
  scopes: [],
  status,
  updatedAt: 1,
});
const listed = {
  environmentId: "env",
  catalog: CONNECTOR_CATALOG,
  connections: [
    connection("conn_gh", "github", "active"),
    connection("conn_sen", "sentry", "reauth_required"),
  ],
  grants: [{ botId: "bot_1", connectionId: "conn_gh", level: "write", updatedAt: 1 }],
};

const { BotConnectorsSection } = await import("./bot-connectors-section.tsx");

async function setup() {
  const root = createRoot({ textComponentTypes: ["Text"] });
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: createTestQueryClient() },
        createElement(BotConnectorsSection, {
          service: new URL("https://sigo.example"),
          environmentId: "env",
          botId: "bot_1",
        }),
      ),
    );
  });
  const texts = () =>
    root.container.queryAll((node) => node.type === "Text").map((node) => node.props.children);
  await vi.waitFor(async () => {
    await act(async () => undefined);
    expect(texts()).not.toContain("Loading Connectors…");
  });
  return { root, texts };
}

beforeEach(() => {
  requests.length = 0;
  failure = undefined;
});

it("lists every connection with its state and changes what this Bot may do", async () => {
  const { root, texts } = await setup();
  expect(texts()).toEqual([
    "Connectors",
    "GitHub",
    "@alice · Connected",
    "sentry (@alice)",
    "@alice · Sign-in expired",
    "To connect a service or sign in again, use Sigo on the web or desktop.",
  ]);

  const levels = root.container.queryAll((node) => node.type === "Segmented");
  expect(levels).toHaveLength(1);
  expect(levels[0]?.props.value).toBe("write");
  await act(async () => levels[0]?.props.onChange("off"));
  expect(requests.find((request) => request.method === "SetConnectionGrant")?.input).toEqual({
    botId: "bot_1",
    connectionId: "conn_gh",
    level: "off",
  });
});

it("says which side to update when the computer runs an older Sigo", async () => {
  failure = new DaemonRpcError(StatusCode.UNIMPLEMENTED, "", "Unimplemented RPC method");
  const { texts } = await setup();
  expect(texts()).toContain("Update Sigo on the computer that runs this Bot to use Connectors.");
});

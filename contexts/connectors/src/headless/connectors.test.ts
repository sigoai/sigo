import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { expect, test } from "vitest";

import type { ConnectionGrant, ConnectionView, ListConnectorsResponse } from "../contract.ts";
import { CONNECTOR_CATALOG, connectorErrorText, grantLevelsOf, listBotServices } from "./index.ts";

const BOT = "bot_1";

/** Two services of the catalog, so that a service which is added later changes no test. */
const CATALOG = CONNECTOR_CATALOG.filter(({ id }) => id === "github" || id === "linear");

function connection(id: string, connectorId: string, patch: Partial<ConnectionView> = {}) {
  return {
    id,
    environmentId: "env",
    connectorId,
    kind: "catalog",
    displayName: `${connectorId} (@alice)`,
    externalAccountId: `${connectorId}:1`,
    externalAccountLabel: "@alice",
    scopes: [],
    status: "active",
    updatedAt: 1,
    ...patch,
  } satisfies ConnectionView;
}

const grant = (connectionId: string, level: ConnectionGrant["level"], botId = BOT) => ({
  botId,
  connectionId,
  level,
  updatedAt: 1,
});

const listed = (patch: Partial<ListConnectorsResponse>): ListConnectorsResponse => ({
  environmentId: "env",
  catalog: CATALOG,
  connections: [],
  grants: [],
  ...patch,
});

const summary = (data: ListConnectorsResponse, only?: readonly string[]) =>
  listBotServices(data, BOT, only).map(({ name, row }) => [name, row?.connection.id, row?.level]);

test("lists every connection, and the services that have none", () => {
  expect(
    summary(
      listed({
        connections: [connection("conn_a", "github"), connection("conn_b", "github")],
        grants: [grant("conn_a", "read"), grant("conn_b", "write", "bot_2")],
      }),
    ),
  ).toEqual([
    ["GitHub", "conn_a", "read"],
    ["GitHub", "conn_b", "off"],
    ["Linear", undefined, undefined],
  ]);
});

test("a sign-in to a service that the catalog does not list yet is still shown", () => {
  const data = listed({
    connections: [connection("conn_s", "sentry", { status: "reauth_required" })],
    grants: [grant("conn_s", "read")],
  });
  const [service] = listBotServices(data, BOT, ["sentry"]);
  expect(service).toMatchObject({ name: "sentry (@alice)", row: { connection: { id: "conn_s" } } });
  expect(service?.entry).toBeUndefined();
});

test("a server that the owner added is no service", () => {
  const added = connection("conn_m", "mcp", {
    kind: "owner_added",
    serverUrl: "https://docs.example/mcp",
  });
  const services = listBotServices(listed({ connections: [added] }), BOT);
  expect(services.map(({ row }) => row)).toEqual([undefined, undefined]);
});

test("a server that the owner added is on or off", () => {
  expect(grantLevelsOf("owner_added")).toEqual(["off", "write"]);
  expect(grantLevelsOf("catalog")).toEqual(["off", "read", "write"]);
});

test("shows the daemon's own words only when they name the next step", () => {
  const mismatch = new DaemonRpcError(
    StatusCode.FAILED_PRECONDITION,
    DOMAIN_CODES.ACCOUNT_MISMATCH,
    "Use a token of @alice.",
  );
  expect(connectorErrorText(mismatch, "Could not verify.")).toBe("Use a token of @alice.");
  expect(connectorErrorText(new Error("socket"), "Could not verify.")).toBe("Could not verify.");
});

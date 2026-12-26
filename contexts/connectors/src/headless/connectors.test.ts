import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { expect, test } from "vitest";

import type { ConnectionGrant, ConnectionView, ListConnectorsResponse } from "../contract.ts";
import {
  CONNECTOR_CATALOG,
  connectorErrorText,
  connectorsProblem,
  formatConnectionStatus,
  grantLevelsOf,
  projectBotConnectors,
} from "./index.ts";

const BOT = "bot_1";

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
  catalog: CONNECTOR_CATALOG,
  connections: [],
  grants: [],
  ...patch,
});

const summary = (data: ListConnectorsResponse, only?: readonly string[]) =>
  projectBotConnectors(data, BOT, only).services.map((row) => [
    row.name,
    row.connection?.id,
    row.grant?.level,
    row.connectedForBot,
  ]);

test("lists every connection, and the services that have none", () => {
  expect(
    summary(
      listed({
        connections: [
          connection("conn_a", "github"),
          connection("conn_b", "github"),
          connection("conn_old", "github", { status: "disconnected" }),
        ],
        grants: [grant("conn_a", "read"), grant("conn_b", "write", "bot_2")],
      }),
    ),
  ).toEqual([
    ["GitHub", "conn_a", "read", true],
    ["GitHub", "conn_b", undefined, false],
    ["Linear", undefined, undefined, false],
  ]);
});

test("a disconnected service shows once, so that connecting it again keeps its grants", () => {
  const data = listed({
    connections: [connection("conn_old", "github", { status: "disconnected" })],
    grants: [grant("conn_old", "write")],
  });
  expect(summary(data, ["github"])).toEqual([["GitHub", "conn_old", "write", false]]);
});

test("a sign-in to a service that the catalog does not list yet is still shown", () => {
  const data = listed({
    connections: [connection("conn_s", "sentry", { status: "reauth_required" })],
    grants: [grant("conn_s", "read")],
  });
  const [row] = projectBotConnectors(data, BOT, ["sentry"]).services;
  expect(row).toMatchObject({ name: "sentry (@alice)", connection: { id: "conn_s" } });
  expect(row?.entry).toBeUndefined();
});

test("a server that the owner added is listed on its own", () => {
  const added = connection("conn_m", "mcp", {
    kind: "owner_added",
    serverUrl: "https://docs.example/mcp",
  });
  const { services, ownerAdded } = projectBotConnectors(listed({ connections: [added] }), BOT);
  expect(services.map((row) => row.connection)).toEqual([undefined, undefined]);
  expect(ownerAdded).toEqual([{ connection: added, grant: undefined, driftedCount: 0 }]);
});

test("a server that the owner added is on or off", () => {
  expect(grantLevelsOf("owner_added")).toEqual(["off", "write"]);
  expect(grantLevelsOf("catalog")).toEqual(["off", "read", "write"]);
});

test("names the state of a connection", () => {
  expect(formatConnectionStatus("active")).toBe("Connected");
  expect(formatConnectionStatus("changed")).toBe("Changed");
  expect(formatConnectionStatus("reauth_required")).toBe("Sign-in expired");
  expect(formatConnectionStatus("disconnected")).toBe("Not connected");
});

test("tells which side is too old to talk about Connectors", () => {
  const error = (status: StatusCode, code = "") => new DaemonRpcError(status, code, "text");
  expect(connectorsProblem(error(StatusCode.FAILED_PRECONDITION, DOMAIN_CODES.UPDATE_CLIENT))).toBe(
    "Update Sigo on this device to use Connectors.",
  );
  expect(connectorsProblem(error(StatusCode.UNIMPLEMENTED))).toBe(
    "Update Sigo on the computer that runs this Bot to use Connectors.",
  );
  expect(connectorsProblem(new Error("offline"))).toBe(
    "Could not load Connectors. Check the connection to the computer.",
  );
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

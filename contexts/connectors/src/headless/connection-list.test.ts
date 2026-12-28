import { expect, test } from "vitest";

import type { ConnectionGrant, ConnectionView, ListConnectorsResponse } from "../contract.ts";
import {
  CONNECTOR_CATALOG,
  connectionStateOf,
  filterCatalog,
  listBotConnections,
  listCatalog,
  listConnectionRows,
  withGrant,
} from "./index.ts";

const IRIS = "bot_iris";
const NOVA = "bot_nova";
const NAMES = new Map([
  [IRIS, "Iris"],
  [NOVA, "Nova"],
]);

const connection = (
  id: string,
  connectorId: string,
  account: string,
  patch: Partial<ConnectionView> = {},
): ConnectionView => ({
  id,
  environmentId: "env",
  connectorId,
  kind: "catalog",
  displayName: account,
  externalAccountId: account,
  externalAccountLabel: account,
  scopes: [],
  status: "active",
  updatedAt: 1,
  ...patch,
});

const grant = (
  botId: string,
  connectionId: string,
  level: ConnectionGrant["level"],
): ConnectionGrant => ({ botId, connectionId, level, updatedAt: 1 });

const wiki = connection("conn_wiki", "mcp", "https://wiki.acme.example/mcp", {
  kind: "owner_added",
  displayName: "Acme wiki",
  serverUrl: "https://wiki.acme.example/mcp",
});

/** Two services of the catalog, so that a service which is added later changes no test. */
const CATALOG = CONNECTOR_CATALOG.filter(({ id }) => id === "github" || id === "linear");

const data: ListConnectorsResponse = {
  environmentId: "env",
  catalog: CATALOG,
  connections: [
    wiki,
    connection("conn_linear", "linear", "Payments", { status: "reauth_required" }),
    connection("conn_work", "github", "acme-bot"),
    connection("conn_own", "github", "zio-314"),
  ],
  grants: [
    grant(IRIS, "conn_own", "write"),
    grant(NOVA, "conn_work", "read"),
    grant(IRIS, "conn_wiki", "write"),
  ],
};

test("lists the connections of the computer in the order of the catalog", () => {
  expect(listConnectionRows(data).map((row) => [row.name, row.account])).toEqual([
    ["GitHub", "zio-314"],
    ["GitHub", "acme-bot"],
    ["Linear", "Payments"],
    ["Acme wiki", "wiki.acme.example"],
  ]);
});

test("the level is that of the asked Bot", () => {
  expect(listBotConnections(data, NOVA).map((row) => [row.connection.id, row.level])).toEqual([
    ["conn_own", "off"],
    ["conn_work", "read"],
    ["conn_linear", "off"],
    ["conn_wiki", "off"],
  ]);
});

test("two sign-ins with one account are told apart by the day", () => {
  const twins = [
    connection("conn_a", "linear", "", { authorizedAt: new Date(2026, 11, 23, 12).getTime() }),
    connection("conn_b", "linear", "", { authorizedAt: new Date(2026, 11, 26, 12).getTime() }),
    connection("conn_c", "github", "zio-314", {
      authorizedAt: new Date(2026, 11, 20, 12).getTime(),
    }),
  ];
  expect(listConnectionRows({ ...data, connections: twins }).map((row) => row.account)).toEqual([
    "zio-314",
    "Since Dec 23",
    "Since Dec 26",
  ]);
});

test("an unreachable computer wins over every other state", () => {
  const linear = listConnectionRows(data).find((row) => row.connection.id === "conn_linear");
  expect(linear && connectionStateOf(linear)).toBe("expired");
  expect(linear && connectionStateOf(linear, true)).toBe("offline");
});

test("turning on another account turns the first one off, for this Bot only", () => {
  const next = withGrant(data, IRIS, "conn_work", "write");
  const levels = (botId: string) =>
    Object.fromEntries(
      listBotConnections(next, botId).map((row) => [row.connection.id, row.level]),
    );
  expect(levels(IRIS)).toEqual({
    conn_own: "off",
    conn_work: "write",
    conn_linear: "off",
    conn_wiki: "write",
  });
  expect(levels(NOVA)).toMatchObject({ conn_work: "read" });
});

test("turning off leaves the other account as it is", () => {
  const next = withGrant(data, IRIS, "conn_work", "off");
  expect(next.grants).toContainEqual(grant(IRIS, "conn_own", "write"));
});

test("the catalog puts what the computer is signed in to first, and each service once", () => {
  const list = listCatalog(data, { id: IRIS }, NAMES);
  expect(list.unused.map(({ row, detail, another }) => [row.name, detail, another])).toEqual([
    ["GitHub", "acme-bot · used by Nova", true],
    ["Linear", "Payments", true],
  ]);
  expect(list.services).toEqual([]);
  expect(list.kinds).toEqual(["Code", "Planning"]);
});

test("a service whose only account this Bot uses is offered with that account", () => {
  const list = listCatalog(
    { ...data, grants: [grant(IRIS, "conn_linear", "write")] },
    { id: IRIS },
    NAMES,
  );
  expect(list.services.map(({ entry, inUse }) => [entry.name, inUse?.account])).toEqual([
    ["Linear", "Payments"],
  ]);
});

test("the list is shortened by name and by kind", () => {
  const list = listCatalog({ ...data, connections: [], grants: [] }, { id: IRIS }, NAMES);
  const names = (typed: string, kind?: "Code" | "Planning") =>
    filterCatalog(list, typed, kind).services.map(({ entry }) => entry.name);
  expect(names(" hub ")).toEqual(["GitHub"]);
  expect(names("", "Planning")).toEqual(["Linear"]);
  expect(names("Figma")).toEqual([]);
});

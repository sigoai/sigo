import { expect, test } from "vitest";

import type { ConnectionView, ListConnectorsResponse } from "../contract.ts";
import {
  CONNECTOR_CATALOG,
  disconnectLeftover,
  disconnectQuestion,
  listConnectionRows,
  listConnectionUses,
} from "./index.ts";

const connection = (patch: Partial<ConnectionView>): ConnectionView => ({
  id: "conn_linear",
  environmentId: "env",
  connectorId: "linear",
  kind: "catalog",
  displayName: "Payments",
  externalAccountId: "org",
  externalAccountLabel: "Payments",
  scopes: [],
  status: "active",
  updatedAt: 1,
  ...patch,
});
const grant = (botId: string, connectionId: string, level: "off" | "read" | "write") => ({
  botId,
  connectionId,
  level,
  updatedAt: 1,
});
const data: ListConnectorsResponse = {
  environmentId: "env",
  catalog: CONNECTOR_CATALOG,
  connections: [
    connection({}),
    connection({
      id: "conn_wiki",
      connectorId: "mcp",
      kind: "owner_added",
      displayName: "Acme wiki",
      serverUrl: "https://wiki.acme.example/mcp",
    }),
  ],
  grants: [
    grant("bot_iris", "conn_linear", "write"),
    grant("bot_nova", "conn_linear", "read"),
    grant("bot_atlas", "conn_linear", "off"),
    grant("bot_iris", "conn_wiki", "write"),
  ],
};
const [linear, wiki] = listConnectionRows(data);

test("names the Bots that use a connection, and none that turned it off", () => {
  expect(listConnectionUses(data, "conn_linear")).toEqual([
    { botId: "bot_iris", level: "write" },
    { botId: "bot_nova", level: "read" },
  ]);
});

test("asks before a sign-in is ended, in the words of the board", () => {
  expect(linear && disconnectQuestion(linear, "MacBook Pro", 2)).toEqual({
    title: "Disconnect Linear?",
    body: "The sign-in for Payments is deleted from MacBook Pro, and Linear is asked to end it. To use it again, you sign in again. These Bots lose it:",
  });
  expect(linear && disconnectQuestion(linear, "MacBook Pro", 0).body).toBe(
    "The sign-in for Payments is deleted from MacBook Pro, and Linear is asked to end it. No Bot uses it.",
  );
});

test("promises no sign-out for a server that was added by URL", () => {
  expect(wiki && disconnectQuestion(wiki, "MacBook Pro", 1)).toEqual({
    title: "Disconnect Acme wiki?",
    body: "Its address, its tools and its token are deleted from MacBook Pro. To use it again, you add it by URL. These Bots lose it:",
  });
});

test("says what is left to do at the service", () => {
  const message = "Linear did not confirm that the sign-in ended.";
  expect(disconnectLeftover("Linear", "MacBook Pro", { message })).toEqual({
    title: "Linear is disconnected, with one thing left to do",
    body: `The sign-in is deleted from MacBook Pro. ${message}`,
    url: undefined,
  });
});

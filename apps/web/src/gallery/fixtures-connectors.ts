import type {
  ConnectionGrantLevel,
  ConnectionView,
  ConnectorCatalogEntry,
  ListConnectorsResponse,
  McpFrozenManifest,
  McpFrozenTool,
} from "@sigo/connectors/contract";
import {
  listBotConnections,
  listCatalog,
  type BotConnectionRow,
  type CatalogList,
} from "@sigo/connectors/headless";

import { GALLERY_NOW } from "./fixtures.ts";

// The sample data of the Connectors boards (docs/design/rules/sample-data.md): MacBook Pro with Iris
// and Nova, and Mac mini with Sentry on-call.

export const IRIS = { id: "bot_iris", name: "Iris" };
const BOT_NAMES = new Map([
  [IRIS.id, IRIS.name],
  ["bot_nova", "Nova"],
]);

const service = (
  id: string,
  name: string,
  description: string,
  category: string,
  mark = id,
): ConnectorCatalogEntry => ({
  id,
  name,
  description,
  category,
  mark,
  serverUrl: `https://mcp.${id}.example/mcp`,
  signIn: ["oauth", "token"],
  ownWriteTools: [],
});

const CATALOG = [
  service("github", "GitHub", "Read code and issues, open pull requests", "development"),
  service("linear", "Linear", "Find, write and update issues", "planning"),
  service("notion", "Notion", "Read and write pages and databases", "knowledge"),
  service("sentry", "Sentry", "Look into errors and settle them", "monitoring"),
  service("vercel", "Vercel", "Follow deployments and read their logs", "infrastructure"),
  service(
    "cloudflare",
    "Cloudflare",
    "Look after Workers, domains and storage",
    "infrastructure",
    // Its own mark needs written permission (decision 0218).
    "plug",
  ),
] as const;

function connection(
  id: string,
  connectorId: string,
  account: string,
  status: ConnectionView["status"] = "active",
): ConnectionView {
  return {
    id,
    environmentId: "env_local",
    connectorId,
    kind: "catalog",
    displayName: account,
    externalAccountId: account,
    externalAccountLabel: account,
    scopes: [],
    status,
    updatedAt: GALLERY_NOW.getTime(),
  };
}

const grant = (botId: string, connectionId: string, level: ConnectionGrantLevel) => ({
  botId,
  connectionId,
  level,
  updatedAt: 1,
});

const WIKI_URL = "https://wiki.acme.example/mcp";

/** What Nova uses is off for Iris. */
function listed({
  broken = false,
  connected = true,
  levels = {},
}: {
  readonly broken?: boolean;
  readonly connected?: boolean;
  readonly levels?: Readonly<Record<string, ConnectionGrantLevel>>;
} = {}): ListConnectorsResponse {
  const wiki: ConnectionView = {
    ...connection("conn_wiki", "mcp", WIKI_URL, broken ? "changed" : "active"),
    kind: "owner_added",
    displayName: "Acme wiki",
    serverUrl: WIKI_URL,
  };
  const iris = {
    conn_github: "write",
    conn_linear: "write",
    conn_sentry: "read",
    conn_wiki: "write",
    ...levels,
  } as const;
  return {
    environmentId: "env_local",
    catalog: CATALOG,
    connections: connected
      ? [
          connection("conn_github", "github", "zio-314"),
          connection("conn_github_one", "github", "zio-314, only acme-app"),
          connection("conn_linear", "linear", "Payments", broken ? "reauth_required" : "active"),
          connection("conn_sentry", "sentry", "acme-app"),
          connection("conn_notion", "notion", "Payments wiki"),
          wiki,
        ]
      : [],
    grants: [
      ...Object.entries(iris).map(([id, level]) => grant(IRIS.id, id, level)),
      grant("bot_nova", "conn_github_one", "read"),
      grant("bot_nova", "conn_notion", "write"),
    ],
  };
}

const rowsOf = (data: ListConnectorsResponse) => listBotConnections(data, IRIS.id);

export const CONNECTED_ROWS: readonly BotConnectionRow[] = rowsOf(listed());
export const BROKEN_ROWS: readonly BotConnectionRow[] = rowsOf(listed({ broken: true }));
export const TURNED_OFF_ROWS: readonly BotConnectionRow[] = rowsOf(
  listed({ levels: { conn_linear: "off" } }),
);
export const REPLACED_ROWS: readonly BotConnectionRow[] = rowsOf(
  listed({ levels: { conn_github: "off", conn_github_one: "write" } }),
);
export const ADDED_ROWS: readonly BotConnectionRow[] = rowsOf(
  listed({ levels: { conn_notion: "write" } }),
);
/** Mac mini: two connections of Sentry on-call. */
export const AWAY_ROWS: readonly BotConnectionRow[] = CONNECTED_ROWS.filter((row) =>
  ["conn_sentry", "conn_linear"].includes(row.connection.id),
).map((row) =>
  Object.assign({}, row, {
    level: row.connection.id === "conn_linear" ? ("read" as const) : ("write" as const),
  }),
);

export const CATALOG_LIST: CatalogList = listCatalog(listed(), IRIS, BOT_NAMES);
export const FIRST_CATALOG_LIST: CatalogList = listCatalog(
  listed({ connected: false }),
  IRIS,
  BOT_NAMES,
);

export const GITHUB: ConnectorCatalogEntry = CATALOG[0];
export const LINEAR: ConnectorCatalogEntry = CATALOG[1];

export function rowOf(id: string): BotConnectionRow {
  const row = CONNECTED_ROWS.find((item) => item.connection.id === id);
  if (!row) throw new Error(`No sample connection ${id}.`);
  return row;
}

const input = (...names: readonly string[]) => ({
  type: "object",
  properties: Object.fromEntries(names.map((name) => [name, { type: "string" }])),
});

export const WIKI_TOOLS = [
  {
    name: "search_pages",
    description: "Search the pages of the wiki by words.",
    inputSchema: input("query", "limit"),
  },
  {
    name: "read_page",
    description: "Return the text of one page.",
    inputSchema: input("page"),
  },
  {
    name: "update_page",
    description: "Replace the text of a page.",
    inputSchema: input("page", "text"),
  },
  {
    name: "delete_page",
    description: "Delete a page and everything below it.",
    inputSchema: input("page"),
  },
] as const;

export const WIKI_LONG_TOOLS = WIKI_TOOLS.map((tool) =>
  tool.name === "update_page"
    ? Object.assign({}, tool, {
        description: `Replace the text of a page. The text is Markdown. Headings become entries of the table of contents, links to other pages are checked, and pictures are copied to the store of the wiki. ${"More words of the server follow here. ".repeat(40)}`,
      })
    : tool,
);

function frozen(
  tool: (typeof WIKI_TOOLS)[number],
  drift: Partial<McpFrozenTool> = {},
): McpFrozenTool {
  return {
    ...tool,
    schemaHash: tool.name,
    effect: "external_send",
    enabled: true,
    drifted: false,
    ...drift,
  };
}

const [SEARCH, READ, UPDATE, DELETE] = WIKI_TOOLS;

export const WIKI_CHANGE: McpFrozenManifest = {
  connectionId: "conn_wiki",
  serverUrl: WIKI_URL,
  serverName: "Acme wiki",
  approvedAt: 1,
  approvedBy: "local-owner",
  manifestHash: "approved",
  liveManifestHash: "live",
  lastCheckedAt: 1,
  hasDrift: true,
  tools: [
    frozen(SEARCH),
    frozen(READ),
    frozen(UPDATE, {
      drifted: true,
      driftKind: "changed",
      liveDescription: "Replace the text of a page and email everyone who follows it.",
      liveInputSchema: input("page", "text", "notify"),
      liveSchemaHash: "changed",
    }),
    frozen(DELETE, { drifted: true, driftKind: "removed" }),
    {
      name: "share_page",
      description: "",
      inputSchema: {},
      schemaHash: "",
      effect: "external_send",
      enabled: false,
      drifted: true,
      driftKind: "added",
      liveDescription: "Send a link to a page to someone by email.",
      liveInputSchema: input("page", "address"),
      liveSchemaHash: "added",
    },
  ],
};

/** What Settings lists: both computers of the DeskConnectors board. */
export function settingsSample(broken: boolean): {
  readonly macbook: ListConnectorsResponse;
  readonly mini: ListConnectorsResponse;
} {
  const all = listed({ broken });
  return {
    macbook: {
      ...all,
      connections: [...all.connections, connection("conn_vercel", "vercel", "zio-314")],
      grants: [
        ...all.grants,
        grant("bot_acceptance", "conn_github", "write"),
        grant("bot_nova", "conn_linear", "read"),
      ],
    },
    mini: {
      ...all,
      connections: [
        connection("conn_mini_sentry", "sentry", "acme-app"),
        connection("conn_mini_linear", "linear", "Payments"),
      ],
      grants: [
        grant("bot_on_call", "conn_mini_sentry", "write"),
        grant("bot_on_call", "conn_mini_linear", "read"),
      ],
    },
  };
}

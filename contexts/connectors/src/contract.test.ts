import { expect, test } from "vitest";

import {
  buildConnectServicesSettingPayload,
  CONNECTOR_CATALOG,
  connectorCatalogEntrySchema,
  recommendedConnectorsForPreset,
} from "./contract.ts";

test("the catalog of this release is GitHub by code or token and Linear by OAuth or token", () => {
  expect(CONNECTOR_CATALOG.map(({ id, serverUrl, signIn }) => [id, serverUrl, signIn])).toEqual([
    ["github", "https://api.githubcopilot.com/mcp/", ["device_code", "token"]],
    ["linear", "https://mcp.linear.app/mcp", ["oauth", "token"]],
  ]);
  for (const entry of CONNECTOR_CATALOG) {
    expect(connectorCatalogEntrySchema.parse(entry)).toEqual(entry);
  }
});

test("a preset is offered only the connectors that this release lists", () => {
  expect(recommendedConnectorsForPreset("issue-to-pr")).toEqual(["github", "linear"]);
  expect(recommendedConnectorsForPreset("sentry-hotfix")).toEqual(["github"]);
  expect(recommendedConnectorsForPreset("blank")).toEqual(["github", "linear"]);
  expect(
    buildConnectServicesSettingPayload({ preset: "pr-acceptance" }).details.connectorIds,
  ).toEqual(["github"]);
});

test("a way to sign in that this client does not know leaves the entry usable", () => {
  const entry = { ...CONNECTOR_CATALOG[0], signIn: ["passkey", "token", "oauth"] };
  expect(connectorCatalogEntrySchema.parse(entry).signIn).toEqual(["token", "oauth"]);
});

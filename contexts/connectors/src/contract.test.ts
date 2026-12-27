import { expect, test } from "vitest";

import {
  buildConnectServicesSettingPayload,
  CONNECTOR_CATALOG,
  connectorCatalogEntrySchema,
  recommendedConnectorsForPreset,
} from "./contract.ts";

test("this client can read every entry of the catalog of this release", () => {
  expect(CONNECTOR_CATALOG.length).toBeGreaterThan(0);
  for (const entry of CONNECTOR_CATALOG) {
    expect(connectorCatalogEntrySchema.parse(entry)).toEqual(entry);
  }
});

test("a preset is offered only the connectors that this release lists", () => {
  expect(recommendedConnectorsForPreset("issue-to-pr")).toEqual(["github", "linear"]);
  expect(recommendedConnectorsForPreset("sentry-hotfix")).toEqual(["sentry", "github"]);
  expect(recommendedConnectorsForPreset("blank")).toEqual(CONNECTOR_CATALOG.map(({ id }) => id));
  expect(
    buildConnectServicesSettingPayload({ preset: "pr-acceptance" }).details.connectorIds,
  ).toEqual(["github"]);
});

test("a way to sign in that this client does not know leaves the entry usable", () => {
  const entry = { ...CONNECTOR_CATALOG[0], signIn: ["passkey", "token", "oauth"] };
  expect(connectorCatalogEntrySchema.parse(entry).signIn).toEqual(["token", "oauth"]);
});

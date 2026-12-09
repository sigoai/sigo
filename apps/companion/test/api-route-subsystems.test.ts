import { describe, expect, test } from "vitest";

import { BOT_MIGRATION_AND_SNAPSHOT_ROUTES } from "../src/bot-migration-api.ts";
import { BOT_ROUTES } from "../src/bots-api.ts";
import { BOT_DELIVERY_ROUTES, LIVE_PREVIEW_ROUTES } from "../src/bots-delivery-api.ts";
import { CONNECTOR_ROUTES } from "../src/connectors-api.ts";
import { DEVICE_ROUTES } from "../src/device-api.ts";
import { lazySubsystemsFor } from "../src/http.ts";
import { INBOX_ROUTES } from "../src/inbox-api.ts";
import { MODEL_ACCESS_ROUTES } from "../src/model-access-api.ts";
import { OWNER_ROUTES } from "../src/owner-api.ts";
import { ROUTINE_ROUTES } from "../src/routines-api.ts";
import { SKILL_ROUTES } from "../src/skills-api.ts";

// ADR-0049 decision 8: the route tables are the single source of which lazily built subsystem a path needs, so any
// route added to a table is covered without a second list to keep in sync.

const botRuntimeTables = {
  BOT_ROUTES,
  BOT_DELIVERY_ROUTES,
  BOT_MIGRATION_AND_SNAPSHOT_ROUTES,
  SKILL_ROUTES,
  CONNECTOR_ROUTES,
  MODEL_ACCESS_ROUTES,
  ROUTINE_ROUTES,
};

describe("lazySubsystemsFor", () => {
  test.each(Object.entries(botRuntimeTables))(
    "every %s path needs only the Bot runtime",
    (_, routes) => {
      const paths = Object.keys(routes);
      expect(paths.length).toBeGreaterThan(0);
      for (const path of paths) expect(lazySubsystemsFor(path)).toEqual(["botRuntime"]);
    },
  );

  test("Live Preview routes need the Bot runtime and the Live Preview listener", () => {
    const paths = Object.keys(LIVE_PREVIEW_ROUTES);
    expect(paths).toEqual(["/api/bots/preview/open", "/api/bots/preview/wake"]);
    for (const path of paths)
      expect(lazySubsystemsFor(path)).toEqual(["botRuntime", "livePreview"]);
  });

  test("Environment, Access, and Inbox routes and workbench APIs need no lazy subsystem", () => {
    for (const routes of [OWNER_ROUTES, DEVICE_ROUTES, INBOX_ROUTES]) {
      for (const path of Object.keys(routes)) expect(lazySubsystemsFor(path)).toEqual([]);
    }
    expect(lazySubsystemsFor("/api/terminals")).toEqual([]);
    expect(lazySubsystemsFor("/api/bots/unknown")).toEqual([]);
  });
});

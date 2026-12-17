import { z } from "zod";

import {
  exportBotMigration,
  getBotSnapshotKey,
  importBotMigration,
  publishBotSnapshots,
} from "../../../contexts/bots/src/client.ts";
import {
  exportBotMigrationRequestSchema,
  importBotMigrationRequestSchema,
} from "../../../contexts/bots/src/contract.ts";
import { botErrorResponse } from "./bot-errors.ts";
import type { ProtoBackendRegistry } from "./registry.ts";
import { BOT_API_PATHS } from "./test-paths.ts";
import { registerTypedDeviceRoutes } from "./typed-device-routes.ts";
import { registerTypedRoutes, typedRoute } from "./typed-routes.ts";

const anyBody = z.unknown();

const BOT_SNAPSHOT_ROUTES = {
  [BOT_API_PATHS.snapshotKey]: typedRoute(anyBody, (rpc, _body, signal) =>
    getBotSnapshotKey(rpc, signal),
  ),
  [BOT_API_PATHS.publishSnapshots]: typedRoute(anyBody, (rpc, _body, signal) =>
    publishBotSnapshots(rpc, signal),
  ),
  [BOT_API_PATHS.exportMigration]: typedRoute(exportBotMigrationRequestSchema, exportBotMigration),
  [BOT_API_PATHS.importMigration]: typedRoute(importBotMigrationRequestSchema, importBotMigration),
};

/**
 * Register the Bot snapshot and migration calls for the Local owner and Trusted devices (see
 * `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoBotSnapshotRoutes(registry: ProtoBackendRegistry): void {
  registerTypedRoutes(registry, BOT_SNAPSHOT_ROUTES, botErrorResponse);
  registerTypedDeviceRoutes(registry, BOT_SNAPSHOT_ROUTES, botErrorResponse);
}

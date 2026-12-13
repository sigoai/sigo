import { BOT_MIGRATION_AND_SNAPSHOT_ROUTES } from "./bot-migration-api.ts";
import type { BotScopeRoute } from "./bot-route-auth.ts";
import { BOT_ROUTES } from "./bots-api.ts";
import { BOT_DELIVERY_ROUTES, LIVE_PREVIEW_ROUTES } from "./bots-delivery-api.ts";
import { CONNECTOR_ROUTES } from "./connectors-api.ts";
import type { LazySubsystem } from "./http.ts";
import { MODEL_ACCESS_ROUTES } from "./model-access-api.ts";
import { ROUTINE_ROUTES } from "./routines-api.ts";
import { SKILL_ROUTES } from "./skills-api.ts";

const BOT_RUNTIME: readonly LazySubsystem[] = ["botRuntime"];

export const BOT_ROUTE_GROUPS: ReadonlyArray<{
  readonly routes: Readonly<Record<string, BotScopeRoute>>;
  readonly needs: readonly LazySubsystem[];
}> = [
  { routes: BOT_ROUTES, needs: BOT_RUNTIME },
  { routes: BOT_DELIVERY_ROUTES, needs: BOT_RUNTIME },
  { routes: LIVE_PREVIEW_ROUTES, needs: ["botRuntime", "livePreview"] },
  { routes: BOT_MIGRATION_AND_SNAPSHOT_ROUTES, needs: BOT_RUNTIME },
  { routes: SKILL_ROUTES, needs: BOT_RUNTIME },
  { routes: CONNECTOR_ROUTES, needs: BOT_RUNTIME },
  { routes: MODEL_ACCESS_ROUTES, needs: BOT_RUNTIME },
  { routes: ROUTINE_ROUTES, needs: BOT_RUNTIME },
];

const routes = new Map(BOT_ROUTE_GROUPS.flatMap(({ routes: group }) => Object.entries(group)));

export function botRuntimeRoute(path: string): BotScopeRoute | undefined {
  return routes.get(path);
}

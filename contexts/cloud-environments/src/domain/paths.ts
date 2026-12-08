import { isRelayId } from "@sigo/relay/contract";

export const CLOUD_ENVIRONMENTS_PATH = "/v1/cloud/environments";
export const CLOUD_USAGE_PATH = "/v1/cloud/usage";
export const CLOUD_PLAN_PATH = "/v1/cloud/plan";
export const WEBHOOK_ROUTES_PATH = "/v1/webhooks/routes";
export const WEBHOOK_INGRESS_PREFIX = "/wh/";

const BOT_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const ARCHIVE_PAGE_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const WEBHOOK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export function isBotId(value: unknown): value is string {
  return typeof value === "string" && BOT_ID_PATTERN.test(value);
}

export function isArchivePageId(value: unknown): value is string {
  return typeof value === "string" && ARCHIVE_PAGE_ID_PATTERN.test(value);
}

export function cloudEnvironmentPath(environmentId: string): string {
  return `${CLOUD_ENVIRONMENTS_PATH}/${environmentId}`;
}

export function cloudEnvironmentWakePath(environmentId: string): string {
  return `${CLOUD_ENVIRONMENTS_PATH}/${environmentId}/wake`;
}

export function cloudEnvironmentHibernatePath(environmentId: string): string {
  return `${CLOUD_ENVIRONMENTS_PATH}/${environmentId}/hibernate`;
}

export function cloudEnvironmentHeartbeatPath(environmentId: string): string {
  return `${CLOUD_ENVIRONMENTS_PATH}/${environmentId}/heartbeat`;
}

export function cloudEnvironmentMigrationExportPath(environmentId: string): string {
  return `${CLOUD_ENVIRONMENTS_PATH}/${environmentId}/migration-export`;
}

export type CloudEnvironmentRoute = {
  environmentId: string;
  action: "status" | "wake" | "hibernate" | "heartbeat" | "migration-export";
};

export function readCloudEnvironmentPath(pathname: string): CloudEnvironmentRoute | undefined {
  const parts = pathname.split("/");
  if (parts[1] !== "v1" || parts[2] !== "cloud" || parts[3] !== "environments") return;
  const environmentId = parts[4];
  if (!isRelayId(environmentId)) return;
  if (parts.length === 5) return { environmentId, action: "status" };
  if (parts.length !== 6) return;
  const action = parts[5];
  if (
    action === "wake" ||
    action === "hibernate" ||
    action === "heartbeat" ||
    action === "migration-export"
  ) {
    return { environmentId, action };
  }
  return;
}

export function webhookRoutePath(routeId: string): string {
  return `${WEBHOOK_ROUTES_PATH}/${routeId}`;
}

export function webhookRouteRepointPath(routeId: string): string {
  return `${WEBHOOK_ROUTES_PATH}/${routeId}/repoint`;
}

export type WebhookRouteAction = {
  routeId: string;
  action: "delete" | "repoint";
};

export function readWebhookRoutePath(pathname: string): WebhookRouteAction | undefined {
  const parts = pathname.split("/");
  if (parts[1] !== "v1" || parts[2] !== "webhooks" || parts[3] !== "routes") return;
  const routeId = parts[4];
  if (!isRelayId(routeId)) return;
  if (parts.length === 5) return { routeId, action: "delete" };
  if (parts.length === 6 && parts[5] === "repoint") return { routeId, action: "repoint" };
  return;
}

export function readWebhookIngressToken(pathname: string): string | undefined {
  if (!pathname.startsWith(WEBHOOK_INGRESS_PREFIX)) return;
  const token = pathname.slice(WEBHOOK_INGRESS_PREFIX.length);
  return WEBHOOK_TOKEN_PATTERN.test(token) ? token : undefined;
}

export function environmentWebhookMailboxPath(environmentId: string): string {
  return `/v1/environments/${environmentId}/webhooks`;
}

export function environmentWebhookAckPath(environmentId: string, deliveryId: string): string {
  return `/v1/environments/${environmentId}/webhooks/${deliveryId}/ack`;
}

export type EnvironmentWebhookMailboxRoute =
  | { environmentId: string; action: "list" }
  | { environmentId: string; action: "ack"; deliveryId: string };

export function readEnvironmentWebhookMailboxPath(
  pathname: string,
): EnvironmentWebhookMailboxRoute | undefined {
  const parts = pathname.split("/");
  if (parts[1] !== "v1" || parts[2] !== "environments" || parts[4] !== "webhooks") return;
  const environmentId = parts[3];
  if (!isRelayId(environmentId)) return;
  if (parts.length === 5) return { environmentId, action: "list" };
  if (parts.length === 7 && parts[6] === "ack" && isRelayId(parts[5])) {
    return { environmentId, action: "ack", deliveryId: parts[5] };
  }
  return;
}

export function botPresenceSnapshotPath(environmentId: string): string {
  return `/v1/environments/${environmentId}/bot-presence`;
}

export function readBotPresenceSnapshotPath(pathname: string): string | undefined {
  const parts = pathname.split("/");
  if (
    parts.length !== 5 ||
    parts[1] !== "v1" ||
    parts[2] !== "environments" ||
    parts[4] !== "bot-presence"
  ) {
    return;
  }
  const environmentId = parts[3];
  return isRelayId(environmentId) ? environmentId : undefined;
}

export function botReadSnapshotPath(environmentId: string, botId: string): string {
  return `/v1/environments/${environmentId}/bots/${botId}/read-snapshot`;
}

export function readBotReadSnapshotPath(
  pathname: string,
): { environmentId: string; botId: string } | undefined {
  const parts = pathname.split("/");
  if (
    parts.length !== 7 ||
    parts[1] !== "v1" ||
    parts[2] !== "environments" ||
    parts[4] !== "bots" ||
    parts[6] !== "read-snapshot"
  ) {
    return;
  }
  const environmentId = parts[3];
  const botId = parts[5];
  if (!isRelayId(environmentId) || !isBotId(botId)) return;
  return { environmentId, botId };
}

export function botReadArchivePagePath(
  environmentId: string,
  botId: string,
  pageId: string,
): string {
  return `/v1/environments/${environmentId}/bots/${botId}/read-snapshot/pages/${pageId}`;
}

export function readBotReadArchivePagePath(
  pathname: string,
): { environmentId: string; botId: string; pageId: string } | undefined {
  const parts = pathname.split("/");
  if (
    parts.length !== 9 ||
    parts[1] !== "v1" ||
    parts[2] !== "environments" ||
    parts[4] !== "bots" ||
    parts[6] !== "read-snapshot" ||
    parts[7] !== "pages"
  ) {
    return;
  }
  const environmentId = parts[3];
  const botId = parts[5];
  const pageId = parts[8];
  if (!isRelayId(environmentId) || !isBotId(botId) || !isArchivePageId(pageId)) return;
  return { environmentId, botId, pageId };
}

export const CLOUD_MIGRATIONS_PREFIX = "/v1/cloud/migrations/";

export function migrationStagePath(migrationId: string): string {
  return `${CLOUD_MIGRATIONS_PREFIX}${migrationId}`;
}

export function readMigrationStagePath(pathname: string): string | undefined {
  if (!pathname.startsWith(CLOUD_MIGRATIONS_PREFIX)) return;
  const migrationId = pathname.slice(CLOUD_MIGRATIONS_PREFIX.length);
  return isRelayId(migrationId) ? migrationId : undefined;
}

export function botMigrationSnapshotPath(environmentId: string, botId: string): string {
  return `/v1/environments/${environmentId}/bots/${botId}/migration-snapshot`;
}

export function readBotMigrationSnapshotPath(
  pathname: string,
): { environmentId: string; botId: string } | undefined {
  const parts = pathname.split("/");
  if (
    parts.length !== 7 ||
    parts[1] !== "v1" ||
    parts[2] !== "environments" ||
    parts[4] !== "bots" ||
    parts[6] !== "migration-snapshot"
  ) {
    return;
  }
  const environmentId = parts[3];
  const botId = parts[5];
  if (!isRelayId(environmentId) || !isBotId(botId)) return;
  return { environmentId, botId };
}

export function environmentPreviewPath(environmentId: string, previewSubPath: string): string {
  const normalized = previewSubPath.startsWith("/preview/")
    ? previewSubPath
    : previewSubPath.startsWith("/")
      ? `/preview${previewSubPath}`
      : `/preview/${previewSubPath}`;
  return `/v1/environments/${environmentId}${normalized}`;
}

export function readEnvironmentPreviewPath(
  pathname: string,
): { environmentId: string; previewPath: string } | undefined {
  const parts = pathname.split("/");
  if (
    parts.length < 6 ||
    parts[1] !== "v1" ||
    parts[2] !== "environments" ||
    parts[4] !== "preview"
  ) {
    return;
  }
  const environmentId = parts[3];
  if (!isRelayId(environmentId)) return;
  const previewSub = parts.slice(5).join("/");
  if (previewSub !== "redeem" && !previewSub.startsWith("app/")) return;
  return { environmentId, previewPath: `/preview/${previewSub}` };
}

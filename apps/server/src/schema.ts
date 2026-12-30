// Full schema for the shared D1 database: aggregates tables exported by each context.
// drizzle-kit generates migrations/ from here, and the runtime uses it to open the database.
// When a new context owns tables, export them from its `./schema` entrypoint and re-export them here.
export * from "@sigo/relay/schema";
export * from "@sigo/accounts/schema";
export * from "@sigo/notifications/schema";
export * from "@sigo/cloud-environments/schema";
export * from "@sigo/workspaces/schema";
export { workspaceExplainerDepartures } from "./explainer-departure-schema.ts";
export { explainerReports, explainerReportLimits } from "./explainer-report-schema.ts";
export { workspaceRoutes, workspaceRecoveryNotices } from "./workspace-route-schema.ts";

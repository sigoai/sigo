// Tables owned by the notifications context (push gateway) in the shared D1 database. Aggregated by apps/server for drizzle-kit migrations.
export {
  accountPushTokens,
  liveActivityInstallations,
  liveActivityReports,
  pushCredentialForwards,
  pushCredentialReports,
  pushCredentials,
  pushForwards,
  pushInstallations,
  pushRegistrations,
} from "./gateway/schema.ts";

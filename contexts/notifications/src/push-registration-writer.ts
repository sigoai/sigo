import type { DatabaseSync } from "node:sqlite";

import type { GatewayCredential, PushRegistrationForGatewayInput } from "./contract.ts";

type RegistrationSchema = "main" | "notifications";

function rememberGatewayCredential(
  database: DatabaseSync,
  schema: RegistrationSchema,
  device: string,
  registration: string,
  credential: GatewayCredential | undefined,
): void {
  database
    .prepare(`UPDATE ${schema}.gateway_credentials SET current = 0 WHERE device = ?`)
    .run(device);
  if (!credential) return;
  database
    .prepare(
      `INSERT INTO ${schema}.gateway_credentials (credential, device, gateway, registration, current)
     VALUES (?, ?, ?, ?, 1)
     ON CONFLICT(credential) DO UPDATE SET device=excluded.device, gateway=excluded.gateway,
       registration=excluded.registration, current=1`,
    )
    .run(credential.credential, device, credential.gateway, registration);
}

/** Write registration state within the caller's transaction. */
export function writePushRegistration(
  database: DatabaseSync,
  schema: RegistrationSchema,
  device: string,
  registration: PushRegistrationForGatewayInput,
  gatewayCredentials: boolean,
): void {
  database
    .prepare(
      `
    INSERT INTO ${schema}.registrations (device, registration, key, token, platform, registered_at,
      done_only_when_away)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(device) DO UPDATE SET registration=excluded.registration, key=excluded.key,
      token=excluded.token, platform=excluded.platform,
      done_only_when_away=excluded.done_only_when_away,
      registered_at=CASE WHEN registered_at = 0 THEN excluded.registered_at ELSE registered_at END
  `,
    )
    .run(
      device,
      registration.registration,
      registration.encryptionKey,
      registration.token,
      registration.platform,
      Date.now(),
      (registration.doneOnlyWhenAway ?? true) ? 1 : 0,
    );
  if (registration.liveActivity)
    database
      .prepare(
        `INSERT INTO ${schema}.live_activity_keys (device, installation, key) VALUES (?, ?, ?)
         ON CONFLICT(device) DO UPDATE SET installation=excluded.installation, key=excluded.key`,
      )
      .run(device, registration.liveActivity.installation, registration.liveActivity.displayKey);
  else database.prepare(`DELETE FROM ${schema}.live_activity_keys WHERE device = ?`).run(device);
  if (gatewayCredentials)
    rememberGatewayCredential(
      database,
      schema,
      device,
      registration.registration,
      registration.gatewayCredential,
    );
}

export function pruneUntrustedRegistrations(
  database: DatabaseSync,
  schema: RegistrationSchema,
  trusted: ReadonlySet<string>,
): void {
  const rows = database.prepare(`SELECT device FROM ${schema}.registrations`).all();
  const purge = database.prepare(`DELETE FROM ${schema}.registrations WHERE device = ?`);
  for (const { device } of rows) {
    if (typeof device === "string" && !trusted.has(device)) purge.run(device);
  }
}

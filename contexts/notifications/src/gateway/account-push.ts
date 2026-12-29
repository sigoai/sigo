import { environmentLinks } from "@sigo/relay/schema";
import { and, eq, isNotNull, lt, lte, ne, sql, type SQL } from "drizzle-orm";

import {
  accountPushRegistrationSchema,
  MAX_SEALED_PUSH_LENGTH,
  PUSH_PLACEHOLDER,
  pushAssociatedData,
  type PushContent,
  type WorkspacePushPayload,
  type WorkspacePushTarget,
} from "../contract.ts";
import { expo, failure, json, parse, receiptsResponseSchema, sendResponseSchema } from "./expo.ts";
import type { PushGatewayDatabase } from "./handler.ts";
import { accountPushDeliveries, accountPushTokens, pushRegistrations } from "./schema.ts";

// Account-level push delivery through the existing push gateway channel (ADR-0052, SIGO-593).
// Looks up registered Expo push tokens from both direct account device registrations (`account_push_tokens`,
// supporting mobile-only accounts without linked computers) and linked environments (`push_registrations`),
// deduplicates by token, sends via Expo Push, and prunes invalidated DeviceNotRegistered tokens from both tables.

const ACCOUNT_PUSH_TTL_SECONDS = 24 * 60 * 60;

export interface AccountPushOptions {
  readonly db: PushGatewayDatabase;
  readonly expoAccessToken?: string | undefined;
  readonly now?: () => number;
}

export interface AccountPushInput {
  readonly accountId: string;
  readonly title: string;
  readonly body: string;
  readonly data: WorkspacePushPayload;
  readonly collapseId?: string | undefined;
}

export interface AccountPushResult {
  readonly sent: number;
  readonly failed: number;
}

export interface AccountPushRegistrationActor {
  readonly id: string;
  /** SQL boolean: true while the Account exists and is not being deleted. */
  readonly canRegister: SQL<boolean>;
}

/**
 * Registers (`PUT`) or removes (`DELETE`) a mobile device's Expo push token directly under an Account so
 * mobile-only accounts without linked computers receive Workspace pushes. Reassigning the same push token to another
 * Account on the same phone clears the previous Account's binding atomically.
 */
export async function handleAccountPushDevice(
  request: Request,
  account: AccountPushRegistrationActor,
  device: string,
  body: string,
  options: Pick<AccountPushOptions, "db" | "now">,
): Promise<Response> {
  const { db } = options;
  const now = options.now?.() ?? Date.now();
  const owned = and(
    eq(accountPushTokens.accountId, account.id),
    eq(accountPushTokens.device, device),
  );

  if (request.method === "DELETE") {
    await db.delete(accountPushTokens).where(owned);
    return json({ revoked: true });
  }
  if (request.method !== "PUT") return new Response(null, { status: 405 });

  const registration = parse(accountPushRegistrationSchema, body);
  if (!registration) return failure("invalid_request", 400);

  const [, , inserted] = await db.batch([
    db.delete(accountPushTokens).where(and(owned, account.canRegister)),
    db
      .delete(accountPushTokens)
      .where(
        and(
          eq(accountPushTokens.token, registration.token),
          ne(accountPushTokens.accountId, account.id),
          account.canRegister,
        ),
      ),
    db
      .insert(accountPushTokens)
      .select(
        db
          .select({
            accountId: sql`${account.id}`.as("account_id"),
            device: sql`${device}`.as("device"),
            token: sql`${registration.token}`.as("token"),
            platform: sql`${registration.platform}`.as("platform"),
            registeredAt: sql`${now}`.as("registered_at"),
            development: sql`${Number(registration.development)}`.as("development"),
            encryptionKey: sql`${registration.encryptionKey ?? null}`.as("encryption_key"),
          })
          .from(sql`(select 1)`)
          .where(account.canRegister),
      )
      .returning({ device: accountPushTokens.device }),
  ]);

  if (inserted.length === 0) return json({ error: "session_required" }, 401);
  return json({ registered: true });
}

/** Removes all direct account push registrations when an Account is deleted. */
export async function forgetAccountPushTokens(
  db: PushGatewayDatabase,
  accountId: string,
): Promise<void> {
  await db.batch([
    db.delete(accountPushTokens).where(eq(accountPushTokens.accountId, accountId)),
    db.delete(accountPushDeliveries).where(eq(accountPushDeliveries.accountId, accountId)),
  ]);
}

interface TokenTarget {
  readonly token: string;
  readonly platform: string;
  readonly envRegistrations: { readonly environmentId: string; readonly device: string }[];
  readonly accountDevices: string[];
}

export async function sendAccountPush(
  options: AccountPushOptions,
  input: AccountPushInput,
): Promise<AccountPushResult> {
  const [accountRows, envRows] = await Promise.all([
    options.db
      .select({
        device: accountPushTokens.device,
        token: accountPushTokens.token,
        platform: accountPushTokens.platform,
      })
      .from(accountPushTokens)
      .where(eq(accountPushTokens.accountId, input.accountId)),
    options.db
      .select({
        environmentId: pushRegistrations.environmentId,
        device: pushRegistrations.device,
        token: pushRegistrations.token,
        platform: pushRegistrations.platform,
      })
      .from(pushRegistrations)
      .innerJoin(
        environmentLinks,
        eq(environmentLinks.environmentId, pushRegistrations.environmentId),
      )
      .where(eq(environmentLinks.accountId, input.accountId)),
  ]);

  if (accountRows.length === 0 && envRows.length === 0) return { sent: 0, failed: 0 };

  const byToken = new Map<string, TokenTarget>();
  for (const row of accountRows) {
    const existing = byToken.get(row.token);
    if (existing) {
      existing.accountDevices.push(row.device);
    } else {
      byToken.set(row.token, {
        token: row.token,
        platform: row.platform,
        envRegistrations: [],
        accountDevices: [row.device],
      });
    }
  }
  for (const row of envRows) {
    const existing = byToken.get(row.token);
    if (existing) {
      existing.envRegistrations.push({ environmentId: row.environmentId, device: row.device });
    } else {
      byToken.set(row.token, {
        token: row.token,
        platform: row.platform,
        envRegistrations: [{ environmentId: row.environmentId, device: row.device }],
        accountDevices: [],
      });
    }
  }

  let sent = 0;
  let failed = 0;

  for (const target of byToken.values()) {
    const message = {
      to: target.token,
      title: input.title,
      body: input.body,
      data: input.data,
      ttl: ACCOUNT_PUSH_TTL_SECONDS,
      priority: "high" as const,
      ...(target.platform === "ios" && {
        interruptionLevel: "active" as const,
        ...(input.collapseId !== undefined && { collapseId: input.collapseId }),
      }),
    };

    try {
      const { data: ticket } = sendResponseSchema.parse(
        await expo("send", message, options.expoAccessToken),
      );
      if (ticket.details?.error === "DeviceNotRegistered") {
        for (const device of target.accountDevices) {
          await options.db
            .delete(accountPushTokens)
            .where(
              and(
                eq(accountPushTokens.accountId, input.accountId),
                eq(accountPushTokens.device, device),
                eq(accountPushTokens.token, target.token),
              ),
            );
        }
        for (const reg of target.envRegistrations) {
          await options.db
            .delete(pushRegistrations)
            .where(
              and(
                eq(pushRegistrations.environmentId, reg.environmentId),
                eq(pushRegistrations.device, reg.device),
                eq(pushRegistrations.token, target.token),
              ),
            );
        }
        failed += 1;
      } else if (ticket.status === "ok") {
        sent += 1;
      } else {
        failed += 1;
      }
    } catch {
      // Best-effort account push: provider outages must not fail Workspace mutations.
      failed += 1;
    }
  }

  return { sent, failed };
}

async function seal(device: string, key: string, content: PushContent) {
  const encoder = new TextEncoder();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const secret = await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(atob(key), (char) => char.charCodeAt(0)),
    "AES-GCM",
    false,
    ["encrypt"],
  );
  const additionalData = encoder.encode(pushAssociatedData(device));
  const text = Array.from(content.message ?? "");
  let length = text.length;
  while (true) {
    const bytes = encoder.encode(
      JSON.stringify({
        ...content,
        message: length === text.length ? content.message : text.slice(0, length).join("") + "...",
      }),
    );
    const size = bytes.length + iv.length + 16;
    if (size <= (MAX_SEALED_PUSH_LENGTH * 3) / 4) {
      const encrypted = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData },
        secret,
        bytes,
      );
      return btoa(String.fromCharCode(...iv, ...new Uint8Array(encrypted)));
    }
    if (!length) throw new Error("Workspace notification is too long.");
    length = Math.max(0, length - (size - (MAX_SEALED_PUSH_LENGTH * 3) / 4));
  }
}

async function removeInvalidPhone(
  db: PushGatewayDatabase,
  { accountId, device, token }: { accountId: string; device: string; token: string },
) {
  await db
    .delete(accountPushTokens)
    .where(
      and(
        eq(accountPushTokens.accountId, accountId),
        eq(accountPushTokens.device, device),
        eq(accountPushTokens.token, token),
      ),
    );
}

/** Only direct keyed registrations can receive a Task mention. */
export async function sendTaskMention(
  options: AccountPushOptions,
  input: {
    accountId: string;
    workspace: WorkspacePushTarget;
    title: string;
    text: string;
    through: number;
    state: "blocked" | "handled";
    deviceId?: string;
  },
): Promise<void> {
  const { db } = options;
  const { workspace, accountId, state } = input;
  const subject = JSON.stringify([workspace.service, workspace.workspaceId, workspace.taskId]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(subject));
  const collapse = btoa(String.fromCharCode(...new Uint8Array(digest)));
  const alertId = JSON.stringify([collapse, input.through, state]);
  const registrations = await db
    .select()
    .from(accountPushTokens)
    .where(eq(accountPushTokens.accountId, accountId));
  const deliveries = await db
    .select()
    .from(accountPushDeliveries)
    .where(
      and(
        eq(accountPushDeliveries.accountId, accountId),
        eq(accountPushDeliveries.collapseId, collapse),
      ),
    );
  const content: PushContent = {
    deliveryId: crypto.randomUUID(),
    state,
    title: input.title,
    message: state === "handled" ? null : input.text,
    tail: [],
    thread: collapse,
    collapse,
    request: null,
    workspace: { ...workspace, through: input.through },
  };
  let retry = false;
  for (const registration of registrations) {
    const { device, encryptionKey, token } = registration;
    if (!encryptionKey || device === input.deviceId) continue;
    const accepted = deliveries.filter((row) => row.device === device);
    if (accepted.some((row) => row.alertId === alertId)) continue;
    if (state === "handled" && !accepted.some((row) => row.token === token)) continue;
    try {
      const sealed = await seal(device, encryptionKey, content);
      // Android needs data-only FCM delivery so the background task can decrypt before display.
      const message = {
        data: { registration: device, sealed },
        ttl: ACCOUNT_PUSH_TTL_SECONDS,
        priority: "high" as const,
        ...(registration.platform === "ios" && {
          ...PUSH_PLACEHOLDER,
          mutableContent: true,
          ...(state === "handled"
            ? { interruptionLevel: "passive" }
            : { interruptionLevel: "active", sound: "default" }),
          collapseId: collapse,
        }),
      };
      const { data } = sendResponseSchema.parse(
        await expo("send", { to: token, ...message }, options.expoAccessToken),
      );
      if (data.details?.error === "DeviceNotRegistered") {
        await removeInvalidPhone(db, registration);
      } else if (data.status === "ok") {
        await db
          .insert(accountPushDeliveries)
          .values({
            accountId,
            device,
            alertId,
            collapseId: collapse,
            token,
            acceptedAt: new Date(options.now?.() ?? Date.now()),
            ticket: data.id ?? null,
          })
          .onConflictDoNothing();
      } else retry = true;
    } catch {
      retry = true;
    }
  }
  if (retry) throw new Error("Expo did not accept the Task alert on every phone.");
}

const deliveryKey = (row: { accountId: string; alertId: string; device: string }) =>
  JSON.stringify([row.accountId, row.alertId, row.device]);

/** Claim each ticket once after Expo has had 15 minutes to process it. */
export async function sweepAccountPushReceipts(options: AccountPushOptions): Promise<void> {
  const { db } = options;
  const now = options.now?.() ?? Date.now();
  await db
    .delete(accountPushDeliveries)
    .where(lt(accountPushDeliveries.acceptedAt, new Date(now - 7 * 24 * 60 * 60 * 1000)));
  const due = await db
    .select()
    .from(accountPushDeliveries)
    .where(
      and(
        isNotNull(accountPushDeliveries.ticket),
        lte(accountPushDeliveries.acceptedAt, new Date(now - 15 * 60 * 1000)),
      ),
    )
    .limit(1000);
  const ids = due.flatMap((row) => (row.ticket ? [row.ticket] : []));
  if (!ids.length) return;
  const claimed = await db
    .update(accountPushDeliveries)
    .set({ ticket: null })
    // D1 limits bound parameters per statement. Send the batch as one JSON value.
    .where(
      sql`${accountPushDeliveries.ticket} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
    )
    .returning({
      accountId: accountPushDeliveries.accountId,
      device: accountPushDeliveries.device,
      alertId: accountPushDeliveries.alertId,
    });
  if (!claimed.length) return;
  const claimedKeys = new Set(claimed.map(deliveryKey));
  const tickets = due.filter((row) => claimedKeys.has(deliveryKey(row)));
  const { data } = receiptsResponseSchema.parse(
    await expo("getReceipts", { ids: tickets.map((row) => row.ticket) }, options.expoAccessToken),
  );
  for (const row of tickets) {
    if (row.ticket && data[row.ticket]?.details?.error === "DeviceNotRegistered")
      await removeInvalidPhone(db, row);
  }
}

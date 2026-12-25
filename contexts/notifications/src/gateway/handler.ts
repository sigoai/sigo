import { environmentLinks } from "@sigo/relay/schema";
import { and, eq, inArray, lt } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import {
  pushGatewayReceiptsSchema,
  pushGatewayRegistrationSchema,
  pushGatewaySendSchema,
  type PushGatewayRoute,
} from "../contract.ts";
import {
  expo,
  failure,
  json,
  parse,
  receiptsResponseSchema,
  sendResponseSchema,
  type ExpoTicket,
} from "./expo.ts";
import { accountPushTokens, pushForwards, pushRegistrations } from "./schema.ts";

// Push gateway: environments (signature already verified by caller via EnvironmentLink) register device tokens, submit sealed deliveries, and check receipts.
// The gateway injects the token and forwards to Expo Push; it persists only tokens and forward records, never message payloads.

export type PushGatewayDatabase = DrizzleD1Database<Record<string, unknown>>;

export interface PushGatewayOptions {
  db: PushGatewayDatabase;
  /** Access token required when the Expo project enables enhanced push security. */
  expoAccessToken?: string | undefined;
  now?: () => number;
}

/** Gateway request body limit: a sealed alert fits under 4 KB, leaving room for the JSON wrapper. */
export const MAX_PUSH_GATEWAY_BODY = 8192;
/** Forward record retention: covers the Expo receipt lookup window (~1 day) with margin. */
export const PUSH_FORWARD_RETENTION_MS: number = 7 * 24 * 60 * 60 * 1000;
/**
 * Handle a signature-verified gateway request. `body` is the raw request body read and verified by the caller.
 */
export async function handlePushGateway(
  request: Request,
  route: PushGatewayRoute,
  body: string,
  options: PushGatewayOptions,
): Promise<Response> {
  const { db } = options;
  const now = options.now?.() ?? Date.now();
  const { environmentId } = route;

  if (route.action === "registration") {
    const owned = and(
      eq(pushRegistrations.environmentId, environmentId),
      eq(pushRegistrations.device, route.device),
    );
    if (request.method === "DELETE") {
      await db.delete(pushRegistrations).where(owned);
      return json({ revoked: true });
    }
    if (request.method !== "PUT") return new Response(null, { status: 405 });
    const registration = parse(pushGatewayRegistrationSchema, body);
    if (!registration) return failure("invalid_request", 400);
    await db
      .insert(pushRegistrations)
      .values({ environmentId, device: route.device, ...registration, registeredAt: new Date(now) })
      .onConflictDoUpdate({
        target: [pushRegistrations.environmentId, pushRegistrations.device],
        set: registration,
      });
    return json({ registered: true });
  }

  if (request.method !== "POST") return new Response(null, { status: 405 });

  if (route.action === "send") {
    const send = parse(pushGatewaySendSchema, body);
    if (!send) return failure("invalid_request", 400);
    const [registration] = await db
      .select({ token: pushRegistrations.token })
      .from(pushRegistrations)
      .where(
        and(
          eq(pushRegistrations.environmentId, environmentId),
          eq(pushRegistrations.device, send.device),
        ),
      )
      .limit(1);
    if (!registration) return failure("device_not_registered", 404);
    if (!(await mayReceive(db, environmentId, registration.token)))
      return failure("development_build_required", 403);
    const [, reserved] = await db.batch([
      db
        .delete(pushForwards)
        .where(lt(pushForwards.forwardedAt, new Date(now - PUSH_FORWARD_RETENTION_MS))),
      db
        .insert(pushForwards)
        .values({
          environmentId,
          id: send.id,
          device: send.device,
          token: registration.token,
          forwardedAt: new Date(now),
        })
        .onConflictDoNothing()
        .returning({ id: pushForwards.id }),
    ]);
    if (!reserved.length) return failure("duplicate", 409);
    const forward = and(
      eq(pushForwards.environmentId, environmentId),
      eq(pushForwards.id, send.id),
    );
    let ticket: ExpoTicket;
    try {
      ({ data: ticket } = sendResponseSchema.parse(
        await expo("send", { ...send.message, to: registration.token }, options.expoAccessToken),
      ));
    } catch {
      // Forward failed: release the reserved ID so the same ID can be retried.
      await db.delete(pushForwards).where(forward);
      return failure("provider_unavailable", 502);
    }
    await db
      .update(pushForwards)
      .set({ ticket: ticket.id ?? null })
      .where(forward);
    // Token invalidated: stop holding it for this device; the environment will supply a new token on next registration.
    if (ticket.details?.error === "DeviceNotRegistered")
      await removeToken(db, environmentId, send.device, registration.token);
    return json({ data: ticket });
  }

  const receipts = parse(pushGatewayReceiptsSchema, body);
  if (!receipts) return failure("invalid_request", 400);
  const forwards = await db
    .select({ ticket: pushForwards.ticket, device: pushForwards.device, token: pushForwards.token })
    .from(pushForwards)
    .where(
      and(
        eq(pushForwards.environmentId, environmentId),
        inArray(pushForwards.ticket, receipts.ids),
      ),
    );
  const owned = new Map(
    forwards.flatMap(({ ticket, ...sent }) => (ticket ? [[ticket, sent]] : [])),
  );
  if (!owned.size) return json({ data: {} });
  let data: Record<string, ExpoTicket>;
  try {
    ({ data } = receiptsResponseSchema.parse(
      await expo("getReceipts", { ids: [...owned.keys()] }, options.expoAccessToken),
    ));
  } catch {
    return failure("provider_unavailable", 502);
  }
  const visible: Record<string, ExpoTicket> = {};
  for (const [ticket, { device, token }] of owned) {
    const receipt = data[ticket];
    if (!receipt) continue;
    visible[ticket] = receipt;
    // Delete only if the registration still holds the token used for this send: newer tokens registered since then are unaffected by stale receipts.
    if (receipt.details?.error === "DeviceNotRegistered" && token)
      await removeToken(db, environmentId, device, token);
  }
  return json({ data: visible });
}

/**
 * A development Environment reaches only a development build of the app (ADR-0100), which says so when it registers its
 * token with the Account. An unknown token gets nothing. The refusal is not `device_not_registered`: a daemon answers that
 * one by registering again, and may send straight to Expo until it has.
 */
async function mayReceive(db: PushGatewayDatabase, environmentId: string, token: string) {
  const [link] = await db
    .select({ originKind: environmentLinks.originKind, development: accountPushTokens.development })
    .from(environmentLinks)
    .leftJoin(
      accountPushTokens,
      and(
        eq(accountPushTokens.accountId, environmentLinks.accountId),
        eq(accountPushTokens.token, token),
        eq(accountPushTokens.development, true),
      ),
    )
    .where(eq(environmentLinks.environmentId, environmentId))
    .limit(1);
  return link?.originKind !== "development" || link.development === true;
}

async function removeToken(
  db: PushGatewayDatabase,
  environmentId: string,
  device: string,
  token: string,
) {
  await db
    .delete(pushRegistrations)
    .where(
      and(
        eq(pushRegistrations.environmentId, environmentId),
        eq(pushRegistrations.device, device),
        eq(pushRegistrations.token, token),
      ),
    );
}

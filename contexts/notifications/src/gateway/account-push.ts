import { environmentLinks } from "@sigo/relay/schema";
import { and, eq } from "drizzle-orm";

import type { SpacePushPayload } from "../contract.ts";
import { expo, sendResponseSchema } from "./expo.ts";
import type { PushGatewayDatabase } from "./handler.ts";
import { pushRegistrations } from "./schema.ts";

// Account-level push delivery through the existing push gateway channel (ADR-0052, SIGO-593).
// Looks up registered Expo push tokens across all linked environments owned by an Account,
// deduplicates by token, sends via Expo Push, and prunes invalidated DeviceNotRegistered tokens.

const ACCOUNT_PUSH_TTL_SECONDS = 24 * 60 * 60;

export interface AccountPushOptions {
  readonly db: PushGatewayDatabase;
  readonly expoAccessToken?: string | undefined;
}

export interface AccountPushInput {
  readonly accountId: string;
  readonly title: string;
  readonly body: string;
  readonly data: SpacePushPayload;
  readonly collapseId?: string | undefined;
}

export interface AccountPushResult {
  readonly sent: number;
  readonly failed: number;
}

interface TokenTarget {
  readonly token: string;
  readonly platform: string;
  readonly registrations: { readonly environmentId: string; readonly device: string }[];
}

export async function sendAccountPush(
  options: AccountPushOptions,
  input: AccountPushInput,
): Promise<AccountPushResult> {
  const rows = await options.db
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
    .where(eq(environmentLinks.accountId, input.accountId));

  if (rows.length === 0) return { sent: 0, failed: 0 };

  const byToken = new Map<string, TokenTarget>();
  for (const row of rows) {
    const existing = byToken.get(row.token);
    if (existing) {
      existing.registrations.push({ environmentId: row.environmentId, device: row.device });
    } else {
      byToken.set(row.token, {
        token: row.token,
        platform: row.platform,
        registrations: [{ environmentId: row.environmentId, device: row.device }],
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
        for (const reg of target.registrations) {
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
      // Best-effort account push: provider outages must not fail Space mutations.
      failed += 1;
    }
  }

  return { sent, failed };
}

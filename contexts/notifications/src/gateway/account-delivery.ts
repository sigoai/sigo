import { and, eq, getTableColumns, isNotNull, lt, lte, sql } from "drizzle-orm";
import type { z } from "zod";

import {
  accountGatewayCredentialSchema,
  pushCredentialPath,
  pushGatewayErrorSchema,
  type SealedPushMessage,
} from "../contract.ts";
import {
  expo,
  parse,
  receiptsResponseSchema,
  sendResponseSchema,
  type ExpoTicket,
} from "./expo.ts";
import type { PushGatewayDatabase } from "./handler.ts";
import { accountPushDeliveries, accountPushTokens } from "./schema.ts";

export interface AccountPushOptions {
  readonly db: PushGatewayDatabase;
  readonly expoAccessToken?: string | undefined;
  readonly now?: () => number;
}

type Phone = { token: string; gatewayCredential: string | null };

async function forward<T>(
  credential: string,
  action: "send" | "receipts",
  body: object,
  schema: z.ZodType<T>,
): Promise<T | null> {
  const route = parse(accountGatewayCredentialSchema, credential);
  if (!route) throw new Error("Invalid Account push route.");
  const response = await fetch(new URL(pushCredentialPath(action), route.gateway), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${route.credential}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  });
  const result: unknown = await response.json();
  if (response.ok) return schema.parse(result);
  if (
    response.status === 401 &&
    pushGatewayErrorSchema.safeParse(result).data?.error === "invalid_credential"
  )
    return null;
  throw new Error("Account push gateway unavailable.");
}

/** A credentialed phone always uses its gateway, including on retries. */
export async function deliverAccountAlert(
  phone: Phone,
  message: SealedPushMessage,
  accessToken: string | undefined,
): Promise<ExpoTicket | null> {
  if (phone.gatewayCredential === null) {
    const result = await expo("send", { ...message, to: phone.token }, accessToken);
    return sendResponseSchema.parse(result).data;
  }
  const result = await forward(
    phone.gatewayCredential,
    "send",
    {
      id: crypto.randomUUID(),
      message,
    },
    sendResponseSchema,
  );
  return result?.data ?? null;
}

async function accountReceipts(
  credential: string | null,
  ids: string[],
  accessToken: string | undefined,
): Promise<Record<string, ExpoTicket>> {
  if (credential === null) {
    const result = await expo("getReceipts", { ids }, accessToken);
    return receiptsResponseSchema.parse(result).data;
  }
  const result = await forward(credential, "receipts", { ids }, receiptsResponseSchema);
  return result?.data ?? {};
}

export async function removeInvalidPhone(
  db: PushGatewayDatabase,
  {
    accountId,
    device,
    token,
    gatewayCredential,
  }: { accountId: string; device: string; token: string; gatewayCredential: string | null },
): Promise<void> {
  await db
    .delete(accountPushTokens)
    .where(
      and(
        eq(accountPushTokens.accountId, accountId),
        eq(accountPushTokens.device, device),
        eq(accountPushTokens.token, token),
        sql`${accountPushTokens.gatewayCredential} IS ${gatewayCredential}`,
      ),
    );
}

/** Check each ticket after Expo has had 15 minutes to process it. */
export async function sweepAccountPushReceipts(options: AccountPushOptions): Promise<void> {
  const { db } = options;
  const now = options.now?.() ?? Date.now();
  await db
    .delete(accountPushDeliveries)
    .where(lt(accountPushDeliveries.acceptedAt, new Date(now - 7 * 24 * 60 * 60 * 1000)));
  const due = await db
    .select({
      ...getTableColumns(accountPushDeliveries),
      gatewayCredential: accountPushTokens.gatewayCredential,
    })
    .from(accountPushDeliveries)
    .innerJoin(
      accountPushTokens,
      and(
        eq(accountPushTokens.accountId, accountPushDeliveries.accountId),
        eq(accountPushTokens.device, accountPushDeliveries.device),
        eq(accountPushTokens.token, accountPushDeliveries.token),
      ),
    )
    .where(
      and(
        isNotNull(accountPushDeliveries.ticket),
        lte(accountPushDeliveries.acceptedAt, new Date(now - 15 * 60 * 1000)),
      ),
    )
    .limit(1000);
  // A gateway credential can read only its own tickets. Direct phones share one Expo batch.
  const batches = new Map<string | null, typeof due>();
  for (const row of due) {
    const batch = batches.get(row.gatewayCredential);
    if (batch) batch.push(row);
    else batches.set(row.gatewayCredential, [row]);
  }
  let failed = false;
  for (const [credential, batch] of batches) {
    const ids = batch.flatMap((row) => (row.ticket ? [row.ticket] : []));
    try {
      const data = await accountReceipts(credential, ids, options.expoAccessToken);
      for (const row of batch) {
        if (row.ticket && data[row.ticket]?.details?.error === "DeviceNotRegistered")
          await removeInvalidPhone(db, row);
      }
      // A failed route keeps its tickets for the next sweep. D1 limits bound parameters.
      await db
        .update(accountPushDeliveries)
        .set({ ticket: null })
        .where(
          sql`${accountPushDeliveries.ticket} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
        );
    } catch {
      failed = true;
    }
  }
  if (failed) throw new Error("Some Account push receipts could not be checked.");
}

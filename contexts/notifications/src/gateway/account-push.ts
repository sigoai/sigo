import { and, eq, sql, type SQL } from "drizzle-orm";

import {
  accountPushRegistrationSchema,
  MAX_SEALED_PUSH_LENGTH,
  PUSH_PLACEHOLDER,
  pushAssociatedData,
  type PushContent,
  type SealedPushMessage,
  type WorkspacePushPayload,
  type WorkspacePushTarget,
} from "../contract.ts";
import {
  deliverAccountAlert,
  removeInvalidPhone,
  type AccountPushOptions,
} from "./account-delivery.ts";
import { failure, json, parse } from "./expo.ts";
import type { PushGatewayDatabase } from "./handler.ts";
import { accountPushDeliveries, accountPushTokens } from "./schema.ts";

const ACCOUNT_PUSH_TTL_SECONDS = 24 * 60 * 60;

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
      .where(and(eq(accountPushTokens.token, registration.token), account.canRegister)),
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
            encryptionKey: sql`${registration.encryptionKey}`.as("encryption_key"),
            gatewayCredential:
              sql`${registration.gatewayCredential ? JSON.stringify(registration.gatewayCredential) : null}`.as(
                "gateway_credential",
              ),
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

interface AccountAlert {
  accountId: string;
  state: "blocked" | "handled";
  title: string;
  text: string;
  deviceId?: string;
}

export async function sendMembershipAlert(
  options: AccountPushOptions,
  input: AccountAlert & { membership: WorkspacePushPayload; revision: string },
): Promise<void> {
  const { membership } = input;
  const id =
    membership.kind === "workspace_invitation" ? membership.invitationId : membership.transferId;
  const subject = [membership.service, membership.workspaceId, membership.kind, id];
  await sendAccountAlert(options, input, subject, input.revision, { membership });
}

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
  const { workspace } = input;
  const subject = [
    workspace.service,
    workspace.workspaceId,
    workspace.taskId,
    ...(workspace.documentId ? [workspace.documentId] : []),
  ];
  await sendAccountAlert(options, input, subject, input.through, {
    workspace: { ...workspace, through: input.through },
  });
}

async function sendAccountAlert(
  options: AccountPushOptions,
  input: AccountAlert,
  subject: readonly (string | null)[],
  revision: string | number,
  target: Pick<PushContent, "workspace" | "membership">,
): Promise<void> {
  const { db } = options;
  const { accountId, state } = input;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(subject)),
  );
  const collapse = btoa(String.fromCharCode(...new Uint8Array(digest)));
  const alertId = JSON.stringify([collapse, revision, state]);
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
    ...target,
  };
  let retry = false;
  for (const registration of registrations) {
    const { device, encryptionKey, token } = registration;
    if (device === input.deviceId) continue;
    const accepted = deliveries.filter((row) => row.device === device);
    if (accepted.some((row) => row.alertId === alertId)) continue;
    if (state === "handled" && !accepted.some((row) => row.token === token)) continue;
    try {
      const sealed = await seal(device, encryptionKey, content);
      // Android needs data-only FCM delivery so the background task can decrypt before display.
      const message: SealedPushMessage = {
        data: { registration: device, sealed },
        ttl: ACCOUNT_PUSH_TTL_SECONDS,
        priority: "high",
        ...(registration.platform === "ios" && {
          ...PUSH_PLACEHOLDER,
          mutableContent: true,
          ...(state === "handled"
            ? { interruptionLevel: "passive" }
            : { interruptionLevel: "active", sound: "default" }),
          collapseId: collapse,
        }),
      };
      const data = await deliverAccountAlert(registration, message, options.expoAccessToken);
      if (!data || data.details?.error === "DeviceNotRegistered") {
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
  if (retry) throw new Error("The Account alert was not accepted on every phone.");
}

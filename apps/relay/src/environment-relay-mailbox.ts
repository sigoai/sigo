import { webhookRoutes } from "@sigo/cloud-environments/schema";
import {
  RELAY_WEBHOOK_DELIVER,
  type SealedWebhookDelivery,
} from "@sigo/cloud-environments/contract";
import type { SealedWebhookMailbox } from "@sigo/cloud-environments/server";
import { findEnvironmentLinkState } from "@sigo/relay/server";
import { and, eq } from "drizzle-orm";

import { openDatabase } from "./database.ts";
import {
  matchesLinkGeneration,
  type CompanionConnection,
} from "./environment-relay-connection.ts";

// Relay mailbox coordination: which queued webhook deliveries the Environment is eligible to receive,
// live flushes to an online Host daemon, acknowledgements, and link-generation fencing.

export interface ActiveMailboxLink {
  readonly accountId: string;
  readonly publicKey: string;
  readonly generation: string;
}

export async function activeMailboxLink(
  db: D1Database,
  environmentId: string,
  accountId?: string,
  generation?: string,
): Promise<ActiveMailboxLink | undefined> {
  const link = await findEnvironmentLinkState(openDatabase(db), environmentId);
  if (
    !link ||
    link.unlinking ||
    (accountId !== undefined && link.accountId !== accountId) ||
    (generation !== undefined && link.generation !== generation)
  )
    return;
  return link;
}

export async function mailboxScope(
  mailbox: SealedWebhookMailbox,
  db: D1Database,
  environmentId: string,
  accountId: string,
) {
  const entries = mailbox.entries();
  const legacyRoutes = entries.some((entry) => entry.accountId === null)
    ? await openDatabase(db)
        .select({ routeId: webhookRoutes.routeId, createdAt: webhookRoutes.createdAt })
        .from(webhookRoutes)
        .where(
          and(
            eq(webhookRoutes.accountId, accountId),
            eq(webhookRoutes.environmentId, environmentId),
          ),
        )
    : [];
  const createdAt = new Map(
    legacyRoutes.map((route) => [route.routeId, route.createdAt.getTime()]),
  );
  const eligible = entries.filter(({ accountId: storedOwner, routeId, receivedAt }) =>
    storedOwner === null
      ? (createdAt.get(routeId) ?? Infinity) < receivedAt
      : storedOwner === accountId,
  );
  return { entries, eligible };
}

export async function deliverPendingToHostDaemon(
  mailbox: SealedWebhookMailbox,
  db: D1Database,
  socket: WebSocket,
  environmentId: string,
  accountId: string,
  generation: string,
): Promise<void> {
  const { eligible } = await mailboxScope(mailbox, db, environmentId, accountId);
  if (!(await activeMailboxLink(db, environmentId, accountId, generation))) return;
  const deliveries = mailbox.deliveries(eligible.slice(0, 100).map(({ deliveryId }) => deliveryId));
  for (const delivery of deliveries) {
    try {
      socket.send(RELAY_WEBHOOK_DELIVER + JSON.stringify(delivery));
    } catch {
      // Host daemon socket closed mid-flush; remaining deliveries stay queued for next connect.
      break;
    }
  }
}

/** Queues an X25519-sealed delivery and pushes it live when the Host daemon is online. */
export async function enqueueWebhookDelivery(
  mailbox: SealedWebhookMailbox,
  db: D1Database,
  hostDaemon: [WebSocket, CompanionConnection] | undefined,
  environmentId: string,
  accountId: string,
  generation: string,
  delivery: SealedWebhookDelivery,
): Promise<{ queuedCount: number; deliveredLive: boolean } | undefined> {
  if (!(await activeMailboxLink(db, environmentId, accountId, generation))) return;
  const { entries, eligible } = await mailboxScope(mailbox, db, environmentId, accountId);
  const eligibleEntries = new Set(eligible);
  const isolated = entries.find((entry) => !eligibleEntries.has(entry));
  if (!(await activeMailboxLink(db, environmentId, accountId, generation))) return;
  mailbox.enqueue(delivery, accountId, isolated?.deliveryId);
  const queuedCount = eligible.some(({ deliveryId }) => deliveryId === delivery.deliveryId)
    ? eligible.length
    : eligible.length + 1;
  let deliveredLive = false;
  if (hostDaemon && matchesLinkGeneration(hostDaemon[1].linkGeneration, generation)) {
    try {
      hostDaemon[0].send(RELAY_WEBHOOK_DELIVER + JSON.stringify(delivery));
      deliveredLive = true;
    } catch {
      // Leave queued in mailbox until Host daemon reconnects and drains.
    }
  }
  return { queuedCount, deliveredLive };
}

export async function listPendingWebhooks(
  mailbox: SealedWebhookMailbox,
  db: D1Database,
  environmentId: string,
  accountId: string,
  generation: string,
): Promise<{ queuedCount: number; deliveries: SealedWebhookDelivery[] } | undefined> {
  if (!(await activeMailboxLink(db, environmentId, accountId, generation))) return;
  const { eligible } = await mailboxScope(mailbox, db, environmentId, accountId);
  if (!(await activeMailboxLink(db, environmentId, accountId, generation))) return;
  return {
    queuedCount: eligible.length,
    deliveries: mailbox.deliveries(eligible.slice(0, 100).map(({ deliveryId }) => deliveryId)),
  };
}

export async function acknowledgeWebhook(
  mailbox: SealedWebhookMailbox,
  db: D1Database,
  environmentId: string,
  accountId: string,
  generation: string,
  deliveryId: string,
) {
  const { eligible } = await mailboxScope(mailbox, db, environmentId, accountId);
  if (!(await activeMailboxLink(db, environmentId, accountId, generation))) return;
  const allowed = eligible.some((entry) => entry.deliveryId === deliveryId);
  const acknowledged = allowed && mailbox.acknowledge(deliveryId).acknowledged;
  return { acknowledged, queuedCount: eligible.length - Number(acknowledged) };
}

export async function queuedWebhookCount(
  mailbox: SealedWebhookMailbox,
  db: D1Database,
  environmentId: string,
  accountId: string,
): Promise<number> {
  if (!(await activeMailboxLink(db, environmentId, accountId))) return 0;
  const { eligible } = await mailboxScope(mailbox, db, environmentId, accountId);
  return eligible.length;
}

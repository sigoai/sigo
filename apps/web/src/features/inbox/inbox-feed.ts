import { AccountInboxStore, EnvironmentUpdateRequired } from "@sigo/environment/client";
import { untilAborted } from "@sigo/relay/channel-client";
import { MAX_INBOX_SNAPSHOT_BYTES, readOfflineInbox } from "@sigo/terminals/client";
import { offlineInboxValue, type TerminalInbox } from "@sigo/terminals/contract";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";
import { RemoteAccessRefused } from "../environment/remote-refusal.ts";
import { webOfflineSnapshot } from "../security/offline-snapshot.ts";
import type { InboxRefusal } from "./inbox-view.ts";

/** An agent that reports progress changes its Inbox many times a second. */
const SAVE_MS = 1_000;
const RECONNECT_MS = 3_000;
const MAX_RECONNECT_MS = 60_000;
/** A refused computer may have been updated, or have approved this browser in another tab. */
const REFUSED_RETRY_MS = 60_000;

class ApprovalNeeded extends Error {}

function refusalOf(error: unknown): InboxRefusal | undefined {
  if (error instanceof ApprovalNeeded) return "approval";
  if (error instanceof RemoteAccessRefused) return "revoked";
  if (error instanceof EnvironmentUpdateRequired) return "update";
  return undefined;
}

/** The background channel, asked for again while the account service cannot be reached. */
async function backgroundChannel(client: EnvironmentClient, signal: AbortSignal) {
  let wait = RECONNECT_MS;
  let timer: ReturnType<typeof setTimeout>;
  function again() {
    client.prewarm?.("recent");
    wait = Math.min(wait * 2, MAX_RECONNECT_MS);
    timer = setTimeout(again, wait);
  }
  timer = setTimeout(again, wait);
  try {
    signal.throwIfAborted();
    return await untilAborted(client.backgroundChannel?.(signal) ?? client.channel(), signal);
  } finally {
    clearTimeout(timer);
  }
}

/** Follows one computer's Inbox in the background. It never asks the computer for approval. */
async function* followInbox(
  client: EnvironmentClient,
  signal: AbortSignal,
): AsyncGenerator<TerminalInbox> {
  const release = client.retainInbox?.();
  let stop: (() => void) | undefined;
  let next: TerminalInbox | undefined;
  let failure: Error | undefined;
  let live = false;
  let wake: (() => void) | undefined;
  const resume = () => wake?.();
  signal.addEventListener("abort", resume, { once: true });
  try {
    const channel = await backgroundChannel(client, signal);
    signal.throwIfAborted();
    stop = channel.followInbox((inbox, access) => {
      if (access.failure === "revoked") failure = new RemoteAccessRefused("device_revoked");
      else if (access.status === "update-required")
        failure = new EnvironmentUpdateRequired("update_daemon");
      else if (access.status === "pending-approval") failure = new ApprovalNeeded();
      else if (live && (!inbox.live || access.status === "offline"))
        failure = new Error("The Inbox stream ended.");
      if (inbox.live && inbox.value) {
        live = true;
        next = inbox.value;
      }
      resume();
    });
    while (!signal.aborted) {
      if (failure) throw failure;
      if (next) {
        const inbox = next;
        next = undefined;
        yield inbox;
      } else
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
    }
  } finally {
    signal.removeEventListener("abort", resume);
    stop?.();
    release?.();
  }
}

/** One Inbox per computer of the account, with the last one kept for when a computer is away. */
export function createInboxFeed(service: URL): AccountInboxStore<TerminalInbox> {
  const snapshots = new WeakMap<
    EnvironmentClient,
    NonNullable<ReturnType<typeof webOfflineSnapshot>>
  >();
  const saving = new Map<string, { timer: ReturnType<typeof setTimeout>; inbox: TerminalInbox }>();

  function clientOf(environmentId: string) {
    return resolveEnvironmentSession({ service, environmentId })?.client;
  }

  function snapshotOf(environmentId: string) {
    const client = clientOf(environmentId);
    if (!client) return undefined;
    const existing = snapshots.get(client);
    if (existing) return existing;
    const snapshot = webOfflineSnapshot(client.access, "inbox", MAX_INBOX_SNAPSHOT_BYTES);
    if (snapshot) snapshots.set(client, snapshot);
    return snapshot;
  }

  return new AccountInboxStore<TerminalInbox>(
    async function* (environmentId, signal) {
      const client = clientOf(environmentId);
      if (client) yield* followInbox(client, signal);
    },
    refusalOf,
    RECONNECT_MS,
    {
      load: async (environmentId) =>
        readOfflineInbox((await snapshotOf(environmentId)?.read())?.value),
      save(environmentId, inbox) {
        const waiting = saving.get(environmentId);
        if (waiting) {
          waiting.inbox = inbox;
          return;
        }
        const next = {
          inbox,
          timer: setTimeout(() => {
            saving.delete(environmentId);
            snapshotOf(environmentId)?.save(offlineInboxValue(next.inbox));
          }, SAVE_MS),
        };
        saving.set(environmentId, next);
      },
      // Revoking a computer and signing out erase what is stored; here only a late write is stopped.
      remove(environmentId) {
        clearTimeout(saving.get(environmentId)?.timer);
        saving.delete(environmentId);
      },
    },
    REFUSED_RETRY_MS,
  );
}

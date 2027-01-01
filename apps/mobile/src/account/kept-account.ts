// What a start of the app shows until its Service answers, or while it cannot: who is signed in, and the computers of
// the account. The rows of each computer are kept by its Inbox (ADR-0054).
import { accountSessionSchema } from "@sigo/accounts/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import { accountEnvironmentsSchema, type AccountEnvironments } from "@sigo/relay/contract";
import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { bearerReceipt, mobileAccess, mobileSession } from "../security/access-scopes.ts";
import { mobileOfflineSnapshot } from "../security/offline-snapshot.ts";
import { readStoredBearer } from "./account-client.ts";

const MAX_BYTES = 256 * 1024;
/** The list is read every 10 seconds. Its age on the page counts in minutes. */
const KEEP_EVERY_MS = 60_000;

const keptSchema = z.object({
  session: accountSessionSchema.unwrap(),
  computers: accountEnvironmentsSchema,
});

/** The record belongs to the stored session, so an account that takes its place never gets it. */
function ownerOf(origin: string): string | undefined {
  try {
    const bearer = readStoredBearer(new URL(origin));
    return bearer === undefined ? undefined : bearerReceipt(bearer);
  } catch {
    // Without secure storage nothing is kept and nothing is shown.
    return undefined;
  }
}

function recordOf(origin: string) {
  // No computer owns it: closing one leaves it, and closing the Service erases it.
  const lease = mobileAccess.lease({ origin, environmentId: "" });
  return mobileOfflineSnapshot(lease, "account", MAX_BYTES, ownerOf);
}

let last: { readonly owner: string | undefined; readonly at: number } | undefined;

/** Keeps a list that the Service just sent, with the account that it belongs to. */
export function keepAccount(origin: string, { quota, environments }: AccountEnvironments): void {
  const session = mobileSession(origin);
  if (!session) return;
  const owner = ownerOf(origin);
  const at = Date.now();
  if (last && last.owner === owner && at - last.at < KEEP_EVERY_MS) return;
  last = { owner, at };
  // A connection asks the Service for the key certificate again.
  const computers = environments.map((computer) => ({
    ...computer,
    channelKeyCertificate: undefined,
  }));
  recordOf(origin)?.save({ session, computers: { quota, environments: computers } });
}

/** Puts what was kept where the Service has not answered yet. Its answer replaces it. */
export async function restoreAccount(queries: QueryClient, origin: string): Promise<null> {
  const kept = await recordOf(origin)?.read();
  const record = keptSchema.safeParse(kept?.value);
  if (!kept || !record.success) return null;
  const { session, computers } = record.data;
  const sessionKey = accountQueryKeys.session(origin);
  const computersKey = accountQueryKeys.environments(origin);
  // `null` is an answer too: nobody is signed in.
  if (queries.getQueryData(sessionKey) === null) return null;
  if (session.session.expiresAt.getTime() <= Date.now()) return null;
  if (queries.getQueryData(computersKey) === undefined)
    queries.setQueryData(computersKey, computers, { updatedAt: kept.savedAt });
  if (queries.getQueryData(sessionKey) === undefined) queries.setQueryData(sessionKey, session);
  return null;
}

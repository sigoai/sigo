import { storageAdapter } from "@better-auth/expo/client";
import * as SecureStore from "expo-secure-store";
import { z } from "zod";

import { deviceKeyEnvironments } from "../environment/device-key.ts";
import { sessionStoragePrefix } from "./service-storage.ts";

// Accounts that stay signed in on this phone while another one is in use (decision 0243). The account in use keeps the
// cookie of `account-client.ts` and is not listed here.
// shortcut: a parked session is not renewed, so it ends with its lifetime; renew it here if people keep one for longer.

const options = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const INDEX_SLOT = "sigo.parked-accounts.v1";
/** Splits a long cookie as the client does for the account in use. */
const cookies = storageAdapter({
  getItem: (key) => SecureStore.getItem(key, options),
  getItemAsync: (key) => SecureStore.getItemAsync(key, options),
  setItem: (key, value) => SecureStore.setItem(key, value, options),
  setItemAsync: (key, value) => SecureStore.setItemAsync(key, value, options),
});

const parkedAccountSchema = z.object({
  /** Origin of its Service. */
  service: z.string(),
  // Part of a SecureStore key, which allows only these characters.
  id: z.string().regex(/^[A-Za-z0-9._-]+$/),
  name: z.string(),
  email: z.string(),
  /** Its computers that this phone holds a device key for. Signing out of another account must not delete those. */
  environments: z.array(z.string()),
});

export type ParkedAccount = z.infer<typeof parkedAccountSchema>;
export type AccountUser = Pick<ParkedAccount, "id" | "name" | "email">;

/** Throws when the store cannot be read, so accounts that are only out of reach are never written over. */
async function readIndex(): Promise<ParkedAccount[]> {
  const stored = await SecureStore.getItemAsync(INDEX_SLOT, options);
  if (!stored) return [];
  try {
    return z.array(parkedAccountSchema).parse(JSON.parse(stored));
  } catch {
    // An unreadable list starts over: its accounts have to sign in again.
    return [];
  }
}

let writes: Promise<unknown> = Promise.resolve();

/** One change after the other, so none is lost. */
function changeIndex(
  change: (index: ParkedAccount[]) => ParkedAccount[] | Promise<ParkedAccount[]>,
): Promise<void> {
  const write = writes.then(async () => {
    const next = await change(await readIndex());
    await SecureStore.setItemAsync(INDEX_SLOT, JSON.stringify(next), options);
  });
  writes = write.catch(() => {
    // The caller gets this failure; later changes still run.
  });
  return write;
}

function cookieSlot(service: URL, id: string): string {
  // Always named by origin: which Service is the official one differs between builds.
  return `${sessionStoragePrefix(service, undefined)}_parked_${id}`;
}

/** The accounts of a Service that are not in use, the last one used first. */
export async function parkedAccounts(service: URL): Promise<ParkedAccount[]> {
  await writes;
  return (await readIndex()).filter((account) => account.service === service.origin);
}

/** The account that a computer belongs to, when it is not the one in use. */
export async function parkedOwner(
  service: URL,
  environmentId: string,
): Promise<ParkedAccount | undefined> {
  return (await parkedAccounts(service)).find(({ environments }) =>
    environments.includes(environmentId),
  );
}

export function parkedCookie(service: URL, id: string): Promise<string | null> {
  return cookies.getItemAsync(cookieSlot(service, id));
}

/**
 * Keeps the account in use signed in while another one takes its place. `arriving`: a computer of the other one that
 * this phone holds a key for already.
 */
export async function parkAccount(
  service: URL,
  { id, name, email }: AccountUser,
  cookie: string,
  arriving?: string,
): Promise<void> {
  const slot = cookieSlot(service, id);
  await changeIndex(async (index) => {
    const others = index.filter((known) => known.service !== service.origin || known.id !== id);
    const elsewhere = new Set(
      others
        .filter((known) => known.service === service.origin)
        .flatMap(({ environments }) => environments),
    );
    const environments = (await deviceKeyEnvironments(service.origin)).filter(
      (held) => held !== arriving && !elsewhere.has(held),
    );
    const entry = parkedAccountSchema.parse({
      service: service.origin,
      id,
      name,
      email,
      environments,
    });
    // The cookie first: an account in the list can always be opened. The adapter only logs a failed write.
    await cookies.setItemAsync(slot, cookie);
    if ((await cookies.getItemAsync(slot)) !== cookie)
      throw new Error("Could not keep the Account session.");
    return [entry, ...others];
  });
}

/** The account came into use, so its session is no longer kept here. */
export async function forgetParked(service: URL, id: string): Promise<void> {
  const parked = (await parkedAccounts(service)).some((known) => known.id === id);
  if (!parked) return;
  await changeIndex((index) =>
    index.filter((known) => known.service !== service.origin || known.id !== id),
  );
  await cookies.setItemAsync(cookieSlot(service, id), "");
}

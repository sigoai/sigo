import {
  emptyPaletteMemory,
  forgetUnauthorized,
  itemOwner,
  itemRefKey,
  parsePaletteMemory,
  recordChoice,
  recordVisit,
  serializePaletteMemory,
  type IsOwnerAuthorized,
  type ItemRef,
  type OwnerKey,
  type PaletteMemory,
} from "@sigo/commands";
import { useStore } from "@sigo/state/react";

// Device-local Palette memory (ADR-0065, SIGO-738): one bounded value per Service origin and account in `localStorage`
// (`sigo:palette-memory:v1:<encoded origin>:<encoded accountId>`); entries carry their Environment or Workspace owner.
// Reads are filtered by current authorization; these writes are the best-effort physical cleanup on revocation,
// membership removal, sign-out, account switch, and the reconciliation once per app start.

export const PALETTE_MEMORY_STORAGE_PREFIX = "sigo:palette-memory:v1:";

/** Whose Palette memory: the account signed in to a Service (`local` origin when the page has no Service). */
export interface PaletteAccount {
  readonly origin: string;
  readonly accountId: string;
}

function originPrefix(origin: string): string {
  return `${PALETTE_MEMORY_STORAGE_PREFIX}${encodeURIComponent(origin)}:`;
}

function storageKey(account: PaletteAccount): string {
  return originPrefix(account.origin) + encodeURIComponent(account.accountId);
}

const listeners = new Set<() => void>();
const decoded = new Map<string, { readonly raw: string | null; readonly memory: PaletteMemory }>();

function notify(): void {
  for (const listener of listeners) listener();
}

function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    // Storage that cannot be read behaves as empty memory.
    return null;
  }
}

function keysWithPrefix(prefix: string): string[] {
  try {
    return Array.from(
      { length: localStorage.length },
      (_, at) => localStorage.key(at) ?? "",
    ).filter((key) => key.startsWith(prefix));
  } catch {
    // Storage that cannot be listed has nothing to clean up.
    return [];
  }
}

/** Current memory for an account; the same object while storage is unchanged, so it can back a React store. */
export function readPaletteMemory(account: PaletteAccount): PaletteMemory {
  const key = storageKey(account);
  const raw = readRaw(key);
  const cached = decoded.get(key);
  if (cached && cached.raw === raw) return cached.memory;
  const memory = parsePaletteMemory(raw, account.accountId);
  decoded.set(key, { raw, memory });
  return memory;
}

function write(key: string, memory: PaletteMemory): void {
  try {
    localStorage.setItem(key, serializePaletteMemory(memory));
  } catch {
    // Full or unavailable storage: Palette memory is a ranking hint and can be lost.
  }
  notify();
}

function remove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Unavailable storage holds nothing to remove.
  }
}

function update(account: PaletteAccount, change: (memory: PaletteMemory) => PaletteMemory): void {
  const memory = readPaletteMemory(account);
  const next = change(memory);
  if (next !== memory) write(storageKey(account), next);
}

/** Records one committed navigation; a repeat of the latest destination is not a new visit. */
export function recordPaletteVisit(account: PaletteAccount, ref: ItemRef, now: number): void {
  const itemId = itemRefKey(ref);
  update(account, (memory) =>
    memory.visits[0]?.itemId === itemId
      ? memory
      : recordVisit(memory, { itemId, owner: itemOwner(ref) }, now),
  );
}

/** Records the row chosen for a typed query in a Scope. */
export function recordPaletteChoice(
  account: PaletteAccount,
  choice: { readonly query: string; readonly scope: string; readonly ref: ItemRef },
  now: number = Date.now(),
): void {
  update(account, (memory) =>
    recordChoice(
      memory,
      {
        query: choice.query,
        scope: choice.scope,
        itemId: itemRefKey(choice.ref),
        owner: itemOwner(choice.ref),
      },
      now,
    ),
  );
}

/** Revocation or membership removal: drops these owners' entries for every account of the Service. */
export function forgetPaletteOwners(origin: string, owners: readonly OwnerKey[]): void {
  const removed = new Set(owners);
  const keep: IsOwnerAuthorized = (owner) => !removed.has(owner);
  for (const key of keysWithPrefix(originPrefix(origin))) {
    const accountId = decodeURIComponent(key.slice(originPrefix(origin).length));
    const memory = readPaletteMemory({ origin, accountId });
    const next = forgetUnauthorized(memory, keep);
    if (
      next.visits.length !== memory.visits.length ||
      next.choices.length !== memory.choices.length
    )
      write(key, next);
  }
}

/** Sign-out: removes the memory of every account of the Service. */
export function clearPaletteMemory(origin: string): void {
  for (const key of keysWithPrefix(originPrefix(origin))) remove(key);
  notify();
}

/** Account switch: only the signed-in account keeps memory for its Service. */
export function retainPaletteAccount(account: PaletteAccount): void {
  const kept = storageKey(account);
  const stale = keysWithPrefix(originPrefix(account.origin)).filter((key) => key !== kept);
  for (const key of stale) remove(key);
  if (stale.length > 0) notify();
}

/** Start-up reconciliation against settled authorization. */
export function reconcilePaletteMemory(
  account: PaletteAccount,
  isOwnerAuthorized: IsOwnerAuthorized,
): void {
  update(account, (memory) => {
    const next = forgetUnauthorized(memory, isOwnerAuthorized);
    return next.visits.length === memory.visits.length &&
      next.choices.length === memory.choices.length
      ? memory
      : next;
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(PALETTE_MEMORY_STORAGE_PREFIX)) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

const NO_ACCOUNT = emptyPaletteMemory("");

/** Palette memory of the signed-in account, or empty memory while the account is unknown. */
export function usePaletteMemory(account: PaletteAccount | undefined): PaletteMemory {
  const read = () => (account ? readPaletteMemory(account) : NO_ACCOUNT);
  return useStore({ subscribe, getState: read, getInitialState: read }, (memory) => memory);
}

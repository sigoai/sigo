import { useBrowserAccountSession } from "../account/account-session.ts";
import { useAccountScope } from "../account/account-transport.ts";
import { useDesktopHost, useDesktopHostSnapshot } from "../desktop-host/use-desktop-host.ts";

// The account whose device-local Command palette data (Palette memory and Favorites, ADR-0065) applies here. Both stores
// key their `localStorage` values by `paletteAccountKey`, so they always agree on whose data is read and erased.

/** Whose palette data: the Service origin (`local` without one) and the account signed in to it. */
export interface PaletteAccount {
  readonly origin: string;
  readonly accountId: string;
}

/** Origin of a page without a Service; its only account is `local` too. */
export const LOCAL_PALETTE_ORIGIN = "local";

/** Account id when a Service is known but no account is signed in to it. */
export const SIGNED_OUT_PALETTE_ACCOUNT = "signed-out";

/** Storage key part for one account: `<encoded origin>:<encoded accountId>`. */
export function paletteAccountKey({ origin, accountId }: PaletteAccount): string {
  return `${paletteOriginKey(origin)}${encodeURIComponent(accountId)}`;
}

/** Storage key part shared by every account of a Service: `<encoded origin>:`. */
export function paletteOriginKey(origin: string): string {
  return `${encodeURIComponent(origin)}:`;
}

/** Small stable hash (FNV-1a) so an account email never appears in a storage key. */
function emailHash(email: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < email.length; index += 1) {
    hash ^= email.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Desktop knows its account by email only: the id is a hash of the lowercased email, never the email itself. */
export function desktopPaletteAccountId(email: string): string {
  return `email:${emailHash(email.trim().toLowerCase())}`;
}

/** What the page knows about its sign-in; `undefined` values are still loading. */
export type PaletteSignIn =
  | {
      readonly kind: "desktop";
      readonly pending: boolean;
      /** Signed-in email, or `null` when Desktop answered without a signed-in account. */
      readonly email: string | null | undefined;
    }
  | {
      readonly kind: "browser";
      /** Signed-in user id, `null` when signed out; `undefined` while the session loads or without a Service. */
      readonly userId: string | null | undefined;
    };

/** The palette account for a sign-in state; undefined while it is still loading, so nothing is read or written. */
export function paletteAccountFor(
  serviceOrigin: string | undefined,
  signIn: PaletteSignIn,
): PaletteAccount | undefined {
  const origin = serviceOrigin ?? LOCAL_PALETTE_ORIGIN;
  if (signIn.kind === "desktop") {
    if (signIn.email === undefined)
      return signIn.pending ? undefined : { origin, accountId: SIGNED_OUT_PALETTE_ACCOUNT };
    return {
      origin,
      accountId:
        signIn.email === null ? SIGNED_OUT_PALETTE_ACCOUNT : desktopPaletteAccountId(signIn.email),
    };
  }
  if (serviceOrigin === undefined) return { origin, accountId: LOCAL_PALETTE_ORIGIN };
  if (signIn.userId === undefined) return undefined;
  return { origin, accountId: signIn.userId ?? SIGNED_OUT_PALETTE_ACCOUNT };
}

/** The account whose Palette memory and Favorites apply here; undefined while sign-in state is still loading. */
export function usePaletteAccount(): PaletteAccount | undefined {
  const { service } = useAccountScope();
  const desktopHost = useDesktopHost();
  const desktopSnapshot = useDesktopHostSnapshot(desktopHost);
  const browser = useBrowserAccountSession(desktopHost ? undefined : service);
  if (desktopHost) {
    return paletteAccountFor(service?.origin, {
      kind: "browser",
      userId:
        desktopSnapshot?.status === "pending" ? undefined : (desktopSnapshot?.accountId ?? null),
    });
  }
  return paletteAccountFor(service?.origin, {
    kind: "browser",
    userId: browser.data === undefined ? undefined : (browser.data?.user.id ?? null),
  });
}

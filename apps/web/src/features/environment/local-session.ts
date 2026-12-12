// Local workbench page (ADR-0014): the Host daemon-hosted SPA shell carries the local environment meta tag
// (`<meta name="sigo-local-environment">`), which tells the browser it has a local environment connection.
// Initial open carries a one-time token: exchanged at startup via same-origin `/api/local/session` for an HttpOnly
// cookie, then stripped from the address bar via `history.replaceState`. Only called at the startup entry point.

import { LOCAL_OWNER_FRAGMENT_PARAM } from "@sigo/access/contract";
import { readRelayOrigin } from "@sigo/relay/contract";

import { takeHashParam, takeSearchParam } from "../account/page-location.ts";

const MARK = "sigo-local-environment";
/** Service used by this computer written into the shell by Host daemon (linked Account Service or explicitly configured Relay); omitted if none. */
const SERVICE_MARK = "sigo-local-service";

/** Environment ID in the local environment meta tag (unvalidated); undefined when not on a Local workbench page or during build-time prerender. */
export function readLocalEnvironmentMark(): string | undefined {
  if (typeof document === "undefined") return undefined;
  return document.querySelector<HTMLMetaElement>(`meta[name="${MARK}"]`)?.content;
}

/**
 * Validated Sigo Service used by this computer on the Local workbench page: used when signing in to an Account
 * on the local page or opening other computers via Relay without `?service=` in the URL. Undefined when not on
 * a Local workbench page, not linked to an Account, or when the value is invalid.
 */
export function readLocalServiceMark(): URL | undefined {
  if (readLocalEnvironmentMark() === undefined) return undefined;
  return readRelayOrigin(
    document.querySelector<HTMLMetaElement>(`meta[name="${SERVICE_MARK}"]`)?.content,
  );
}

/**
 * Exchanges a one-time token in the URL for a Local owner cookie and strips it from the address bar (excluded from history and screenshots).
 * Does not throw if redemption fails (expired or already used): the page starts normally, and the workbench prompts to reopen via `sigo open` on 403.
 */
export async function redeemLocalToken(): Promise<void> {
  if (readLocalEnvironmentMark() === undefined) return;
  const legacy = takeSearchParam("token");
  const token = takeHashParam(LOCAL_OWNER_FRAGMENT_PARAM) ?? legacy;
  if (token === null) return;
  await fetch("/api/local/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  }).catch((error: unknown) => console.error(error));
}

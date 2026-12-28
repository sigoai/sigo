import { DESKTOP_PROTOCOL, isAllowedWebOrigin, MOBILE_SCHEME } from "@sigo/accounts/contract";

/** Where services send the browser after a sign-in to a connector. `CALLBACK_PATH` in `sigo-connectors`. */
export const OAUTH_CALLBACK_PATH = "/oauth/callback";
/** The document that names Sigo to those services. `CLIENT_DOCUMENT_PATH` in `sigo-connectors`. */
export const OAUTH_CLIENT_METADATA_PATH = "/oauth/client.json";

export type OAuthCallbackRedirectResult =
  | { ok: true; location: string }
  | { ok: false; error: "invalid_redirect" | "invalid_request" };

function isAllowedOAuthReturnTarget(
  webOrigin: string | undefined,
  rawTarget: string,
): URL | undefined {
  if (!rawTarget || rawTarget.length > 1024) return;
  let target: URL;
  try {
    target = new URL(rawTarget);
  } catch {
    return;
  }
  // Never allow fragments or credentials in the base redirect target.
  if (target.hash || target.username || target.password) return;
  if (target.protocol === `${MOBILE_SCHEME}:`) return target;
  if (target.protocol === `${DESKTOP_PROTOCOL}:`) return target;
  if (isAllowedWebOrigin(webOrigin, target.origin)) return target;
  return;
}

/**
 * The app that started the sign-in. The Host daemon writes it into the state, as
 * `<random>.<base64url address>`, because the callback address has to be the same for every app.
 */
function returnTarget(state: string | null): string | undefined {
  const encoded = state?.split(".")[1];
  if (encoded === undefined) return undefined;
  try {
    const binary = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"));
    return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  } catch {
    return "";
  }
}

/**
 * Builds a stateless, zero-persistence redirect for connector OAuth callbacks. What the service
 * answered is forwarded strictly in the URL fragment so nothing is persisted or logged on the
 * server, and open redirects are rejected fail-closed. A state that names no app goes to the page
 * on the Web that says the sign-in has ended.
 */
export function buildOAuthCallbackRedirect(input: {
  webOrigin?: string | undefined;
  searchParams: URLSearchParams;
}): OAuthCallbackRedirectResult {
  const { searchParams, webOrigin } = input;
  const target = isAllowedOAuthReturnTarget(
    webOrigin,
    returnTarget(searchParams.get("state")) ??
      (webOrigin ? `${webOrigin}${OAUTH_CALLBACK_PATH}` : ""),
  );
  if (!target) return { ok: false, error: "invalid_redirect" };
  if (!searchParams.get("code") && !searchParams.get("error"))
    return { ok: false, error: "invalid_request" };

  const fragment = new URLSearchParams();
  for (const name of ["code", "state", "error", "iss"]) {
    const value = searchParams.get(name);
    if (value) fragment.set(name, value);
  }
  return { ok: true, location: `${target.toString()}#${fragment.toString()}` };
}

/**
 * OAuth Client ID Metadata Document: a service that reads it needs no registration, and the address
 * of the document is the client id. The same for everyone.
 */
export function oauthClientMetadata(input: {
  serviceOrigin: string;
  webOrigin?: string | undefined;
}): Record<string, unknown> {
  const { serviceOrigin, webOrigin } = input;
  return {
    client_id: `${serviceOrigin}${OAUTH_CLIENT_METADATA_PATH}`,
    client_name: "Sigo",
    ...(webOrigin && { client_uri: webOrigin, logo_uri: `${webOrigin}/apple-touch-icon.png` }),
    redirect_uris: [`${serviceOrigin}${OAUTH_CALLBACK_PATH}`],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

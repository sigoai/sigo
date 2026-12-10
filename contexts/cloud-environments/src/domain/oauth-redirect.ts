import { DESKTOP_PROTOCOL, isAllowedWebOrigin, MOBILE_SCHEME } from "@sigo/accounts/contract";

export const OAUTH_CALLBACK_PATH = "/oauth/callback";
export const OAUTH_RETURN_TO_PARAM = "return_to";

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
 * Builds a stateless, zero-persistence redirect for third-party connector OAuth callbacks.
 * OAuth `code` / `state` / `error` values are forwarded strictly in the URL fragment so
 * nothing is persisted or logged on the server, and open redirects are rejected fail-closed.
 */
export function buildOAuthCallbackRedirect(input: {
  webOrigin?: string | undefined;
  searchParams: URLSearchParams;
}): OAuthCallbackRedirectResult {
  const rawTarget =
    input.searchParams.get(OAUTH_RETURN_TO_PARAM) ??
    (input.webOrigin ? `${input.webOrigin}/oauth/callback` : "");
  const target = isAllowedOAuthReturnTarget(input.webOrigin, rawTarget);
  if (!target) return { ok: false, error: "invalid_redirect" };

  const code = input.searchParams.get("code");
  const state = input.searchParams.get("state");
  const error = input.searchParams.get("error");
  const errorDescription = input.searchParams.get("error_description");

  if (!code && !error) return { ok: false, error: "invalid_request" };

  const fragment = new URLSearchParams();
  if (code) fragment.set("code", code);
  if (state) fragment.set("state", state);
  if (error) fragment.set("error", error);
  if (errorDescription) fragment.set("error_description", errorDescription);

  return { ok: true, location: `${target.toString()}#${fragment.toString()}` };
}

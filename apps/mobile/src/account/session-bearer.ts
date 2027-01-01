const SESSION_COOKIE = /^(?:__Secure-)?better-auth\.session_token$/;

/**
 * Extracts the session token from cookies saved by expoClient (`name=value; ...`).
 * It is the signed server Set-Cookie value accepted by the bearer plugin, used as
 * the Bearer token for the computer list, delegated grants, and account JWT exchange.
 */
export function sessionBearer(cookie: string): string | undefined {
  for (const pair of cookie.split(";")) {
    const at = pair.indexOf("=");
    if (at > 0 && SESSION_COOKIE.test(pair.slice(0, at).trim())) {
      const value = pair.slice(at + 1).trim();
      return value || undefined;
    }
  }
}

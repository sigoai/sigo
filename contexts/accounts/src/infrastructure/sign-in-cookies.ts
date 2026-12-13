import { DESKTOP_CODE_COOKIE, type AuthCookie } from "./auth.ts";

/** Clears cookies on the service origin (Max-Age=0) so no session or intermediate state remains in the browser after handoff. */
export function expireCookies(headers: Headers, cookies: AuthCookie[], httpOnly = true): void {
  for (const cookie of cookies)
    headers.append(
      "Set-Cookie",
      `${cookie.name}=; Path=/; Max-Age=0;${httpOnly ? " HttpOnly;" : ""} SameSite=Lax${cookie.attributes.secure ? "; Secure" : ""}`,
    );
}

function readCookie(request: Request, name: string): string | undefined {
  for (const pair of (request.headers.get("cookie") ?? "").split(";")) {
    const at = pair.indexOf("=");
    if (at > 0 && pair.slice(0, at).trim() === name) return pair.slice(at + 1).trim();
  }
}

/** The authorization code written by the plugin is URL-encoded padded base64url; the deep link carries the unpadded form. */
export function readDesktopCode(request: Request): string | undefined {
  const raw = readCookie(request, DESKTOP_CODE_COOKIE);
  if (!raw || !/^[A-Za-z0-9_-]{16,1024}(%3D){0,2}$/.test(raw)) return;
  return raw.replace(/(%3D)+$/, "");
}

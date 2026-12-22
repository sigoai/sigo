import { type AuthCookie } from "./auth.ts";

/** Clears cookies on the service origin (Max-Age=0) so no session or intermediate state remains in the browser after handoff. */
export function expireCookies(headers: Headers, cookies: AuthCookie[]): void {
  for (const cookie of cookies)
    headers.append(
      "Set-Cookie",
      `${cookie.name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${cookie.attributes.secure ? "; Secure" : ""}`,
    );
}

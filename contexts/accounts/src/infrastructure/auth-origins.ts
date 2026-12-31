/** Device code verification page on Web: `${Web}/device?service=<service origin>`, to which better-auth appends `&user_code=`. */
export function deviceVerificationUri(webOrigin: string, serviceOrigin: string): string {
  const url = new URL("/device", webOrigin);
  url.searchParams.set("service", serviceOrigin);
  return url.href;
}

/** better-auth origin patterns: loopback hosts on any port (including default port). */
export const LOOPBACK_ORIGIN_PATTERNS: string[] = [
  "http://127.0.0.1",
  "http://127.0.0.1:*",
  "http://localhost",
  "http://localhost:*",
];

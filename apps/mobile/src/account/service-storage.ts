/**
 * Key prefix (`<prefix>_cookie`) used by expoClient to store session cookies. The official Service keeps
 * `sigo`, while other Services store separately by origin so switching Services never mixes or overwrites sessions.
 */
export function sessionStoragePrefix(service: URL, official: URL | undefined): string {
  if (official?.origin === service.origin) return "sigo";
  const port = service.port ? `_${service.port}` : "";
  return `sigo_${service.protocol.replace(":", "")}_${service.hostname}${port}`.replace(
    /[^A-Za-z0-9._-]/g,
    "_",
  );
}

/** The part of expo-secure-store that expoClient uses. */
export interface SessionStorage {
  getItem(key: string): string | null;
  getItemAsync(key: string): Promise<string | null>;
  setItem(key: string, value: string): void;
  setItemAsync(key: string, value: string): Promise<void>;
}

/**
 * Binds the session cookie to the Service that issued it: each cookie write records that origin under `<prefix>_issuer`,
 * and a cookie recorded for another origin reads as signed out, so neither the Bearer token nor the cookie header leaves
 * the phone. The prefix alone does not prove the issuer: `sigo` belongs to whichever Service a build calls official.
 */
export function issuerBoundStorage(
  storage: SessionStorage,
  service: URL,
  prefix: string,
): SessionStorage {
  const cookieKey = `${prefix}_cookie`;
  const issuerKey = `${prefix}_issuer`;
  const issuedHere = (issuer: string | null) => issuer === null || issuer === service.origin;
  // Cookie first: if the app stops between the two writes, a changed issuer reads as signed out instead of trusted.
  return {
    getItem(key) {
      if (key === cookieKey && !issuedHere(storage.getItem(issuerKey))) return null;
      return storage.getItem(key);
    },
    async getItemAsync(key) {
      if (key !== cookieKey) return storage.getItemAsync(key);
      const issuer = await storage.getItemAsync(issuerKey);
      if (!issuedHere(issuer)) return null;
      const cookie = await storage.getItemAsync(key);
      if (issuer === null && cookie !== null) {
        // Migration: sessions saved before issuers were recorded belong to the Service their prefix names.
        await storage.setItemAsync(issuerKey, service.origin).catch(() => {
          // The session still works; the next read records the issuer again.
        });
      }
      return cookie;
    },
    setItem(key, value) {
      storage.setItem(key, value);
      if (key === cookieKey) storage.setItem(issuerKey, service.origin);
    },
    async setItemAsync(key, value) {
      await storage.setItemAsync(key, value);
      if (key === cookieKey) await storage.setItemAsync(issuerKey, service.origin);
    },
  };
}

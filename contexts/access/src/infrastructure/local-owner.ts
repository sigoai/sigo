import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

// Local owner (ADR-0014): whoever can read the local credential in the state directory is the owner
// of this Computer. Host daemon generates a fresh credential on each startup and writes it to a 0600
// file; `sigo start` / `sigo open` (and other local processes) read it to sign one-time tokens, and
// browsers on the local page exchange the token for an HttpOnly, SameSite=Strict cookie. Session
// values are signed by the current credential and become invalid when it rotates on restart; the
// dev entrypoint (`pnpm dev`, SIGO-161) reuses the same credential across Host daemon auto-restarts so
// already-open pages do not need to re-exchange.

/** Local credential filename (`$SIGO_STATE_DIR/local-credential.json`, mode 0600). */
export const LOCAL_CREDENTIAL_FILE = "local-credential.json";

/** Persisted owner-only local signing key (`$SIGO_STATE_DIR/local-owner.key`, mode 0600) reused across ordinary daemon restarts. */
export const LOCAL_OWNER_KEY_FILE = "local-owner.key";

/** Lifetime of a one-time token. */
export const LOCAL_TOKEN_TTL_MS: number = 5 * 60_000;

/** Max-Age for the Local owner cookie; credentials rotate on Host daemon restarts, so sessions usually expire earlier. */
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

const base64url = /^[A-Za-z0-9_-]+$/;

/** Credential file shape (validated as external input when read back). */
const storedCredentialSchema = z.object({
  secret: z.string().length(43).regex(base64url),
  origin: z.string().regex(/^http:\/\/127\.0\.0\.1:\d{1,5}$/),
});

/** Local credential: signing secret for tokens and the Local workbench origin. */
export interface LocalCredential {
  /** 32-byte random secret, base64url. */
  secret: string;
  /** Local workbench origin (`http://127.0.0.1:<port>`). */
  origin: URL;
}

function writePrivateAtomic(path: string, content: string): void {
  const temporary = `${path}.${process.pid}.${randomBytes(6).toString("hex")}`;
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeSync(fd, content);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, path);
}

function readStoredLocalOwnerSecret(path: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8").trim();
  } catch {
    // Missing or unreadable key file: caller will create a fresh owner-only secret.
    return undefined;
  }
  const parsed = storedCredentialSchema.shape.secret.safeParse(text);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Load or create the owner-only local signing key (`$SIGO_STATE_DIR/local-owner.key`, mode 0600).
 * Reusing this key across ordinary Host daemon restarts and upgrades keeps existing local workbench
 * cookies valid without manual re-entry while keeping `local-credential.json` ephemeral per run.
 */
export function loadOrCreateLocalOwnerSecret(stateDirectory: string): string {
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  const path = join(stateDirectory, LOCAL_OWNER_KEY_FILE);
  const existing = readStoredLocalOwnerSecret(path);
  if (existing) return existing;
  const created = randomBytes(32).toString("base64url");
  try {
    const fd = openSync(path, "wx", 0o600);
    try {
      writeSync(fd, created);
    } finally {
      closeSync(fd);
    }
    return created;
  } catch {
    // Concurrent creator or invalid existing file: re-read if valid, otherwise replace atomically.
    const concurrent = readStoredLocalOwnerSecret(path);
    if (concurrent) return concurrent;
    writePrivateAtomic(path, created);
    return created;
  }
}

/** Atomically replace the persisted local owner signing key so existing local cookies expire on next start. */
export function rotateLocalOwnerSecret(stateDirectory: string): string {
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  const rotated = randomBytes(32).toString("base64url");
  writePrivateAtomic(join(stateDirectory, LOCAL_OWNER_KEY_FILE), rotated);
  return rotated;
}

/**
 * Read the local credential; returns undefined if the file is missing or invalid (Host daemon is not
 * running or has not finished writing it). Readable only by users who can access the state directory
 * (0600 file in a 0700 directory).
 */
export function readLocalCredential(stateDirectory: string): LocalCredential | undefined {
  let text: string;
  try {
    text = readFileSync(join(stateDirectory, LOCAL_CREDENTIAL_FILE), "utf8");
  } catch {
    // Missing or unreadable: treat as Host daemon not running.
    return undefined;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = storedCredentialSchema.safeParse(raw);
  return parsed.success
    ? { secret: parsed.data.secret, origin: new URL(parsed.data.origin) }
    : undefined;
}

function tokenMac(secret: string, payload: string): string {
  return createHmac("sha256", Buffer.from(secret, "base64url"))
    .update(`sigo-local-owner-token\0${payload}`)
    .digest("base64url");
}

function sessionMac(secret: string, nonce: string): string {
  return createHmac("sha256", Buffer.from(secret, "base64url"))
    .update(`sigo-local-owner-session\0${nonce}`)
    .digest("base64url");
}

/** Constant-time comparison of two base64url strings. */
function sameMac(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Sign a one-time token (`<expiresMs>.<nonce>.<HMAC>`) using the local credential. Any process able
 * to read the credential can sign one; Host daemon verifies the HMAC, expiry, and single-use semantics
 * upon redemption.
 */
export function issueLocalOwnerToken(
  credential: Pick<LocalCredential, "secret">,
  now: number = Date.now(),
): string {
  const payload = `${now + LOCAL_TOKEN_TTL_MS}.${randomBytes(16).toString("base64url")}`;
  return `${payload}.${tokenMac(credential.secret, payload)}`;
}

/** Local workbench URL carrying a one-time token; when opened in a browser, the page exchanges the token for a cookie and strips it from the address bar. */
export function localWorkbenchUrl(credential: LocalCredential, token: string): URL {
  const url = new URL("/", credential.origin);
  url.searchParams.set("token", token);
  return url;
}

/**
 * Local owner cookie name, carrying an instance ID derived from the state directory. Because browser
 * cookies are scoped by host rather than port, multiple Local workbenches on the same Computer
 * (multiple worktrees, `sigo start`) use distinct names and do not overwrite each other.
 */
export function localOwnerCookieName(stateDirectory: string): string {
  const instance = createHash("sha256")
    .update(realpathSync(stateDirectory))
    .digest("hex")
    .slice(0, 24);
  return `sigo_local_${instance}`;
}

const tokenPattern = /^(\d{13})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;
/** Session value `<nonce>.<HMAC>`: signed by the current credential so Host daemon does not need to store individual sessions. */
const sessionPattern = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

/**
 * Local owner authentication inside the Host daemon process: holds the current credential, redeems
 * one-time tokens, and issues and verifies resulting sessions. Generates a fresh credential on
 * construction (or accepts a reused secret from the dev entrypoint); `publish` writes it to the
 * state directory so other processes can sign tokens; `close` invalidates sessions and deletes the
 * credential file it wrote.
 */
export class LocalOwnerAuth {
  readonly cookieName: string;
  readonly #stateDirectory: string;
  readonly #secret: string;
  /** Redeemed token nonces -> expiry timestamp; pruned once expired (expired tokens cannot be redeemed anyway). */
  readonly #redeemed = new Map<string, number>();
  #closed = false;
  #published = false;

  /** Generates a fresh secret when omitted; when provided, it must be 32 bytes in base64url (43 chars) or it throws. */
  constructor(stateDirectory: string, secret?: string) {
    if (secret !== undefined && !storedCredentialSchema.shape.secret.safeParse(secret).success)
      throw new Error("Local owner secret must be 43 base64url characters.");
    this.#stateDirectory = stateDirectory;
    this.#secret = secret ?? randomBytes(32).toString("base64url");
    this.cookieName = localOwnerCookieName(stateDirectory);
  }

  /** Current-round credential (used to sign tokens in-process, e.g. when `sigo start` prints the URL). */
  get credential(): Pick<LocalCredential, "secret"> {
    return { secret: this.#secret };
  }

  /** Write the current credential and Local workbench origin to the state directory (0600, written to a temp file then renamed so readers never see partial content). */
  publish(origin: URL): LocalCredential {
    const credential = { secret: this.#secret, origin: origin.origin };
    const path = join(this.#stateDirectory, LOCAL_CREDENTIAL_FILE);
    const temporary = `${path}.${process.pid}.${randomBytes(6).toString("hex")}`;
    const fd = openSync(temporary, "wx", 0o600);
    try {
      writeSync(fd, JSON.stringify(credential));
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, path);
    this.#published = true;
    return { secret: this.#secret, origin: new URL(origin.origin) };
  }

  /** Sign a one-time token. */
  issueToken(now: number = Date.now()): string {
    return issueLocalOwnerToken(this.credential, now);
  }

  /**
   * Redeem a one-time token: creates and returns a new session value only if the HMAC matches, the
   * token is unexpired, and it has not been redeemed before; otherwise returns undefined. Each
   * redemption creates an independent session (for separate tabs/windows to Take control independently).
   */
  redeem(token: unknown, now: number = Date.now()): string | undefined {
    if (typeof token !== "string") return undefined;
    const match = tokenPattern.exec(token);
    if (!match) return undefined;
    const [, expiresText = "", nonce = "", mac = ""] = match;
    if (this.#closed || !sameMac(mac, tokenMac(this.#secret, `${expiresText}.${nonce}`)))
      return undefined;
    const expires = Number(expiresText);
    if (expires <= now || expires > now + LOCAL_TOKEN_TTL_MS) return undefined;
    for (const [used, until] of this.#redeemed) if (until <= now) this.#redeemed.delete(used);
    if (this.#redeemed.has(nonce)) return undefined;
    this.#redeemed.set(nonce, expires);
    const sessionNonce = randomBytes(16).toString("base64url");
    return `${sessionNonce}.${sessionMac(this.#secret, sessionNonce)}`;
  }

  /** Read this instance's Local owner session from the Cookie header; returns it only if valid. */
  session(cookieHeader: string | undefined): string | undefined {
    const value = cookieHeader
      ?.split(";")
      .map((cookie) => cookie.trim())
      .find((cookie) => cookie.startsWith(this.cookieName + "="))
      ?.slice(this.cookieName.length + 1);
    return value && this.has(value) ? value : undefined;
  }

  /** Whether the session is still valid: signed by the current credential and not yet closed. */
  has(session: string): boolean {
    const match = sessionPattern.exec(session);
    if (this.#closed || !match) return false;
    const [, nonce = "", mac = ""] = match;
    return sameMac(mac, sessionMac(this.#secret, nonce));
  }

  /** Set-Cookie header value establishing the session. */
  setCookie(session: string): string {
    return `${this.cookieName}=${session}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MAX_AGE_SECONDS}`;
  }

  /** Invalidate all sessions and delete the credential file written by this instance (no-op if overwritten by a newer round). */
  close(): void {
    this.#closed = true;
    if (!this.#published) return;
    this.#published = false;
    if (readLocalCredential(this.#stateDirectory)?.secret !== this.#secret) return;
    try {
      unlinkSync(join(this.#stateDirectory, LOCAL_CREDENTIAL_FILE));
    } catch {
      // Already deleted: target state already reached.
    }
  }
}

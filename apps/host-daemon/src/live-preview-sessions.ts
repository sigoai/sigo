import { randomBytes, timingSafeEqual } from "node:crypto";

import { isLoopbackPreviewUrl } from "@sigo/bots/contract";

import { readCookie, sha256, SESSION_ID_PATTERN } from "./live-preview-http.ts";

const DEFAULT_GRANT_TTL_MS = 60_000;
const DEFAULT_SESSION_TTL_MS = 15 * 60_000;

interface PreviewGrantRecord {
  readonly proofId: string;
  readonly botId: string;
  readonly title: string;
  readonly targetOrigin: string;
  readonly initialPath: string;
  readonly actorId: string;
  readonly expiresAt: number;
}

interface PreviewSessionRecord {
  readonly id: string;
  readonly secretDigest: Buffer;
  readonly targetOrigin: string;
  readonly expiresAt: number;
}

export interface IssuePreviewGrantInput {
  readonly proofId: string;
  readonly botId: string;
  readonly title: string;
  readonly targetUrl: string;
  readonly actorId: string;
}

export interface IssuedPreviewGrant {
  readonly grantToken: string;
  readonly redeemPath: string;
  readonly previewOrigin?: string | undefined;
  readonly expiresAt: number;
}

/** A redeemed grant: the browser is redirected to `redirectTarget` with the scoped session cookie. */
export interface RedeemedPreviewSession {
  readonly sessionId: string;
  readonly cookieSecret: string;
  readonly redirectTarget: string;
  readonly maxAgeSec: number;
}

export interface PreviewSessionStoreOptions {
  readonly now?: () => number;
  readonly grantTtlMs?: number;
  readonly sessionTtlMs?: number;
  /** Current isolated preview origin, when the listener has started. */
  readonly isolatedOrigin?: () => string | undefined;
}

export interface PreviewSessionStore {
  issueGrant(input: IssuePreviewGrantInput): IssuedPreviewGrant | undefined;
  redeem(grantToken: string): RedeemedPreviewSession | undefined;
  /** Validate a `/preview/app/<sessionId>/` cookie and return the loopback target origin. */
  authorize(sessionId: string, cookieHeader: string | undefined): string | undefined;
  /** True while any unexpired grant or session exists. */
  hasActiveSessions(): boolean;
  clear(): void;
}

/** Single-use grant and scoped session bookkeeping for the Live Preview broker (Decision 0050). */
export function createPreviewSessionStore(
  options: PreviewSessionStoreOptions = {},
): PreviewSessionStore {
  const clock = options.now ?? (() => Date.now());
  const grantTtlMs = options.grantTtlMs ?? DEFAULT_GRANT_TTL_MS;
  const sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;

  const grants = new Map<string, PreviewGrantRecord>();
  const sessions = new Map<string, PreviewSessionRecord>();

  function pruneExpired(now: number): void {
    for (const [key, record] of grants) {
      if (record.expiresAt <= now) grants.delete(key);
    }
    for (const [key, record] of sessions) {
      if (record.expiresAt <= now) sessions.delete(key);
    }
  }

  return {
    issueGrant(input) {
      if (!isLoopbackPreviewUrl(input.targetUrl)) return undefined;
      const parsed = URL.parse(input.targetUrl);
      if (!parsed) return undefined;

      const now = clock();
      pruneExpired(now);

      const grantToken = randomBytes(32).toString("base64url");
      const digestKey = sha256(grantToken).toString("hex");
      const expiresAt = now + grantTtlMs;
      const initialPath = `${parsed.pathname || "/"}${parsed.search}`;

      grants.set(digestKey, {
        proofId: input.proofId,
        botId: input.botId,
        title: input.title,
        targetOrigin: parsed.origin,
        initialPath,
        actorId: input.actorId,
        expiresAt,
      });

      const previewOrigin = options.isolatedOrigin?.();
      return {
        grantToken,
        redeemPath: `/preview/redeem?grant=${encodeURIComponent(grantToken)}`,
        ...(previewOrigin !== undefined && { previewOrigin }),
        expiresAt,
      };
    },

    redeem(grantToken) {
      const now = clock();
      pruneExpired(now);
      const digestKey = sha256(grantToken).toString("hex");
      const record = grants.get(digestKey);
      // Single-use: remove immediately before validating TTL to prevent replay races.
      grants.delete(digestKey);
      if (!record || record.expiresAt <= now) return undefined;

      const sessionId = randomBytes(12).toString("hex");
      const secret = randomBytes(32).toString("base64url");
      sessions.set(sessionId, {
        id: sessionId,
        secretDigest: sha256(secret),
        targetOrigin: record.targetOrigin,
        expiresAt: now + sessionTtlMs,
      });

      const normalizedInitial = record.initialPath.startsWith("/")
        ? record.initialPath
        : `/${record.initialPath}`;
      return {
        sessionId,
        cookieSecret: secret,
        redirectTarget: `/preview/app/${sessionId}${normalizedInitial}`,
        maxAgeSec: Math.max(1, Math.floor(sessionTtlMs / 1000)),
      };
    },

    authorize(sessionId, cookieHeader) {
      if (!SESSION_ID_PATTERN.test(sessionId)) return undefined;

      const now = clock();
      pruneExpired(now);
      const session = sessions.get(sessionId);
      if (!session || session.expiresAt <= now) {
        sessions.delete(sessionId);
        return undefined;
      }

      const cookieVal = readCookie(cookieHeader, `sigo_preview_${sessionId}`);
      if (!cookieVal) return undefined;
      const candidateDigest = sha256(cookieVal);
      if (
        candidateDigest.length !== session.secretDigest.length ||
        !timingSafeEqual(candidateDigest, session.secretDigest)
      ) {
        return undefined;
      }
      return session.targetOrigin;
    },

    hasActiveSessions() {
      pruneExpired(clock());
      return grants.size > 0 || sessions.size > 0;
    },

    clear() {
      grants.clear();
      sessions.clear();
    },
  };
}

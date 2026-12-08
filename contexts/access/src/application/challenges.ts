import type { ProofPurpose } from "../contract.ts";
import { newToken } from "../infrastructure/access-database.ts";

// One-time challenges for proof-of-possession: valid for 60s, bound to purpose, session (for session purposes), and device commitment (for grant purpose); deleted on first use.

const CHALLENGE_LIFETIME_MS = 60_000;
const MAX_PENDING_CHALLENGES = 2048;

export interface Challenge {
  purpose: ProofPurpose;
  expiresAt: number;
  session: string | undefined;
  /** For `grant` purpose: commitment submitted by the device when requesting the challenge. */
  commitment: string | undefined;
}

/** Separate pools for session and device purposes so unauthenticated requests cannot exhaust the session pool. */
export class Challenges {
  readonly #device = new Map<string, Challenge>();
  readonly #session = new Map<string, Challenge>();
  readonly #isSessionPurpose: (purpose: ProofPurpose) => boolean;

  constructor(isSessionPurpose: (purpose: ProofPurpose) => boolean) {
    this.#isSessionPurpose = isSessionPurpose;
  }

  /** Issue a challenge; returns undefined when that pool is full (caller should retry later). */
  issue(purpose: ProofPurpose, session?: string, commitment?: string): string | undefined {
    const pool = this.#pool(purpose);
    const now = Date.now();
    for (const [token, challenge] of pool) {
      if (challenge.expiresAt > now) break;
      pool.delete(token);
    }
    if (pool.size >= MAX_PENDING_CHALLENGES) return undefined;
    const challenge = newToken();
    pool.set(challenge, { purpose, expiresAt: now + CHALLENGE_LIFETIME_MS, session, commitment });
    return challenge;
  }

  /** Consume a challenge: deletes it when purpose and session match, returning the record if unexpired. */
  consume(purpose: ProofPurpose, token: string, session?: string): Challenge | undefined {
    const pool = this.#pool(purpose);
    const challenge = pool.get(token);
    if (!challenge || challenge.purpose !== purpose || challenge.session !== session)
      return undefined;
    pool.delete(token);
    return challenge.expiresAt > Date.now() ? challenge : undefined;
  }

  #pool(purpose: ProofPurpose) {
    return this.#isSessionPurpose(purpose) ? this.#session : this.#device;
  }
}

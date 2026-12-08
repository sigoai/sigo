import { sql } from "drizzle-orm";

import type { AccountsDatabase } from "./auth.ts";
import { rateLimits } from "./schema.ts";

// Non-account endpoints (signing proxy, "My computers") are rate-limited by client IP in the shared rate_limits table alongside better-auth;
// keys use the `sigo:` prefix and bucket name so they never collide with better-auth's "IP + path" keys.

/** Rate-limit rule for an endpoint group: at most `max` requests per IP within `windowSeconds`. */
export interface RateLimitRule {
  bucket: string;
  max: number;
  windowSeconds: number;
}

/**
 * Records one request and checks whether it is still within the limit. Uses cf-connecting-ip written by Cloudflare edge (cannot be spoofed by clients);
 * when this header is absent (non-Cloudflare environments), rate limiting is skipped to match better-auth.
 * Fixed window: the first request after the window expires resets the counter. Uses a single upsert so concurrent requests do not lose counts.
 */
export async function consumeRateLimit(
  db: AccountsDatabase,
  request: Request,
  rule: RateLimitRule,
  now: number = Date.now(),
): Promise<boolean> {
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip) return true;
  const windowStart = now - rule.windowSeconds * 1000;
  const [row] = await db
    .insert(rateLimits)
    .values({
      id: crypto.randomUUID(),
      key: `sigo:${rule.bucket}:${ip}`,
      count: 1,
      lastRequest: now,
    })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`CASE WHEN ${rateLimits.lastRequest} <= ${windowStart} THEN 1 ELSE ${rateLimits.count} + 1 END`,
        lastRequest: sql`CASE WHEN ${rateLimits.lastRequest} <= ${windowStart} THEN ${now} ELSE ${rateLimits.lastRequest} END`,
      },
    })
    .returning({ count: rateLimits.count });
  return (row?.count ?? 1) <= rule.max;
}

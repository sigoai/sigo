import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";

import { ACCOUNT_AUTH_PATH, cliLoopbackOrigin } from "../contract.ts";
import type { AccountsDatabase } from "./auth.ts";
import { encodeBase64Url } from "./encoding.ts";
import { accountSessions, authVerifications } from "./schema.ts";

export interface AppHandOffSource {
  accountId: string;
}

const electronInput = z.object({ token: z.string().regex(/^[a-zA-Z0-9]{32}$/) });
const electronRecord = z.object({
  userId: z.string(),
  sourceSessionTokenHash: z.string(),
  state: z.string().min(1),
});

/** Preserve app provenance across Electron's PKCE exchange without trusting client claims. */
export async function appHandOffSource(
  db: AccountsDatabase,
  request: Request,
): Promise<AppHandOffSource | undefined> {
  if (
    request.method !== "POST" ||
    new URL(request.url).pathname !== `${ACCOUNT_AUTH_PATH}/electron/token`
  )
    return;
  const now = new Date();
  try {
    const input = electronInput.safeParse(await request.clone().json());
    if (!input.success) return;
    const [record] = await db
      .select({ value: authVerifications.value })
      .from(authVerifications)
      .where(
        and(
          eq(authVerifications.identifier, `electron:${input.data.token}`),
          gt(authVerifications.expiresAt, now),
        ),
      )
      .limit(1);
    if (!record) return;
    const { userId, sourceSessionTokenHash, state } = electronRecord.parse(
      JSON.parse(record.value),
    );
    // CLI browser PKCE sign-in shares `/electron/token` using a `cli-<port>-<rand>` state; never mint app provenance for CLI sessions.
    if (cliLoopbackOrigin(state)) return;
    const sessions = await db
      .select({ token: accountSessions.token })
      .from(accountSessions)
      .where(
        and(
          eq(accountSessions.accountId, userId),
          eq(accountSessions.appSession, true),
          gt(accountSessions.expiresAt, now),
        ),
      );
    const hashes = await Promise.all(
      sessions.map(async ({ token }) =>
        encodeBase64Url(
          new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))),
        ),
      ),
    );
    if (hashes.includes(sourceSessionTokenHash)) return { accountId: userId };
  } catch {
    // Unverified handoffs may sign in without the public approval privilege.
  }
}

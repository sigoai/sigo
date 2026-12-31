import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";

import { MOBILE_SCHEME } from "../contract.ts";
import type { AccountsDatabase } from "./auth.ts";
import { digest } from "./lark-proof.ts";
import { authVerifications } from "./schema.ts";

const purpose = "lark-mobile";
const result = z.object({ handoff: z.string(), workspace: z.string() });

export const mobileClient = async (proof: string): Promise<string> =>
  purpose + ":" + (await digest(proof));

export function mobileReturn(attempt: string): string {
  return MOBILE_SCHEME + "://lark?attempt=" + attempt;
}

// The browser holds a reference. Only the initiating phone can claim the session.
export async function prepareMobileHandoff(
  db: AccountsDatabase,
  attempt: { id: string; client: string; target: string },
  handoff: string,
): Promise<{ mobile: string; workspace: string }> {
  const now = new Date();
  await db.insert(authVerifications).values({
    identifier: attempt.client,
    id: purpose + ":" + attempt.id,
    value: JSON.stringify({ handoff, workspace: attempt.target }),
    createdAt: now,
    updatedAt: now,
    expiresAt: new Date(now.getTime() + 180_000),
  });
  return { mobile: attempt.id, workspace: attempt.target };
}

export async function claimMobileHandoff(
  db: AccountsDatabase,
  attempt: string,
  proof: string,
): Promise<{ handoff: string; workspace: string } | undefined> {
  const [row] = await db
    .delete(authVerifications)
    .where(
      and(
        eq(authVerifications.identifier, await mobileClient(proof)),
        eq(authVerifications.id, purpose + ":" + attempt),
        gt(authVerifications.expiresAt, new Date()),
      ),
    )
    .returning({ value: authVerifications.value });
  return row && result.parse(JSON.parse(row.value));
}

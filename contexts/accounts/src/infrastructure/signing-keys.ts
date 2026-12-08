import { gt, isNull, or } from "drizzle-orm";
import { z } from "zod";

import type { AccountsDatabase } from "./auth.ts";
import { signingKeys } from "./schema.ts";

export const SIGNING_KEY_GRACE_SECONDS: number = 30 * 24 * 60 * 60;
const publicKeySchema = z.looseObject({});

/** Project the same published keys as Better Auth's JWKS endpoint without provisioning a key. */
export async function readPublicSigningKeys(db: AccountsDatabase): Promise<unknown> {
  const publishAfter = new Date(Date.now() - SIGNING_KEY_GRACE_SECONDS * 1_000);
  const keys = await db
    .select({
      kid: signingKeys.id,
      alg: signingKeys.alg,
      crv: signingKeys.crv,
      publicKey: signingKeys.publicKey,
    })
    .from(signingKeys)
    .where(or(isNull(signingKeys.expiresAt), gt(signingKeys.expiresAt, publishAfter)));
  return {
    keys: keys.map(({ kid, alg, crv, publicKey }) =>
      Object.assign(
        // Better Auth uses EdDSA for legacy keys stored without an algorithm.
        { alg: alg ?? "EdDSA", ...(crv !== null && { crv }) },
        publicKeySchema.parse(JSON.parse(publicKey)),
        { kid },
      ),
    ),
  };
}

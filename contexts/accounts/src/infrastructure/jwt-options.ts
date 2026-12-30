import type { JwtOptions } from "better-auth/plugins/jwt";

import { accountJwtClaims } from "./account-jwt.ts";
import type { AccountServiceConfig } from "./auth.ts";
import { SIGNING_KEY_GRACE_SECONDS } from "./signing-keys.ts";

/** Account JWT lifetime. Relay verifies locally via JWKS and cannot revoke within this window, so keep it short. */
const ACCOUNT_JWT_TTL = "15m";

/** Shared signing configuration for account JWTs and typed tokens: uses the same JWKS key with iss set to the service origin. */
export function jwtOptions(config: AccountServiceConfig): JwtOptions {
  return {
    schema: { jwks: { modelName: "signingKeys" } },
    jwks: { gracePeriod: SIGNING_KEY_GRACE_SECONDS },
    jwt: {
      issuer: config.serviceOrigin,
      audience: config.serviceOrigin,
      expirationTime: ACCOUNT_JWT_TTL,
      // Besides standard claims such as sub (account id), include only the credential source; do not leak email or avatar to Relay.
      definePayload: ({ session }) => accountJwtClaims(session),
    },
  };
}

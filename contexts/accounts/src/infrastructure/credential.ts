import type { AccountService } from "./account-service.ts";

// Account credential classes and non-hierarchical route authorization policies (ADR-0087 §5).
// PAT and Account JWT have inverse permissions on some routes (for example PAT list/revoke vs linking an Environment),
// so policies declare the explicit set of allowed credential classes rather than a single linear ordering.

/**
 * `personal_access_token_jwt` is an Account JWT that a personal access token minted at `/api/auth/token`, or one whose source is
 * unknown. It is its own class because it may do only what both the token and an Account JWT may do: a gate that refuses a token
 * must refuse it (ADR-0075), and it must not link computers or obtain grants, since it outlives the token's revocation.
 */
export type AccountCredentialClass =
  | "session"
  | "personal_access_token"
  | "account_jwt"
  | "personal_access_token_jwt";

/** `appSession` is the provenance of the session that minted the JWT, so exchanging a session never raises what it may do. */
export type AccountJwtCredential =
  | {
      readonly accountId: string;
      readonly credentialClass: "account_jwt";
      readonly appSession: boolean;
    }
  | {
      readonly accountId: string;
      readonly credentialClass: "personal_access_token_jwt";
      readonly appSession: false;
    };

export type AuthenticatedAccount =
  | {
      readonly accountId: string;
      readonly credentialClass: "session";
      /** True when issued via interactive app sign-in (Web OAuth, Desktop PKCE, app-issued QR handoff). */
      readonly appSession: boolean;
    }
  | {
      readonly accountId: string;
      readonly credentialClass: "personal_access_token";
      readonly appSession: false;
    }
  | AccountJwtCredential;

export type NonAccountAuthMechanism =
  | "environment_signature"
  | "environment_certificate"
  | "installation_key"
  | "push_credential"
  | "webhook_token";

export type AccountCredentialPolicy =
  | {
      readonly kind: "account";
      readonly allow: readonly AccountCredentialClass[];
      readonly appSessionOnly?: true;
    }
  | {
      readonly kind: "dual";
      readonly allow: readonly AccountCredentialClass[];
      readonly alternate: "environment_signature";
    }
  | { readonly kind: "public" }
  | { readonly kind: "non_account"; readonly mechanism: NonAccountAuthMechanism }
  | {
      readonly kind: "sub_router";
      readonly routes: Readonly<Record<string, AccountCredentialPolicy>>;
    };

export const ANY_ACCOUNT_CREDENTIAL: readonly AccountCredentialClass[] = [
  "session",
  "personal_access_token",
  "account_jwt",
  "personal_access_token_jwt",
];
export const SESSION_OR_PAT_CREDENTIAL: readonly AccountCredentialClass[] = [
  "session",
  "personal_access_token",
];
/** The "not a personal access token" policy: also refuses a JWT that a personal access token minted. */
export const SESSION_OR_JWT_CREDENTIAL: readonly AccountCredentialClass[] = [
  "session",
  "account_jwt",
];
export const SESSION_ONLY_CREDENTIAL: readonly AccountCredentialClass[] = ["session"];

export type CredentialCheckResult =
  | { readonly ok: true; readonly account: AuthenticatedAccount }
  | { readonly ok: false; readonly reason: "unauthenticated" }
  | { readonly ok: false; readonly reason: "forbidden"; readonly account: AuthenticatedAccount };

export function evaluateCredential(
  account: AuthenticatedAccount | undefined,
  allow: readonly AccountCredentialClass[],
  options: { readonly appSessionOnly?: boolean } = {},
): CredentialCheckResult {
  if (!account) return { ok: false, reason: "unauthenticated" };
  if (!allow.includes(account.credentialClass)) {
    return { ok: false, reason: "forbidden", account };
  }
  if (options.appSessionOnly && !account.appSession) {
    return { ok: false, reason: "forbidden", account };
  }
  return { ok: true, account };
}

export async function authenticateForPolicy(
  accounts: Pick<AccountService, "authenticate">,
  request: Pick<Request, "headers">,
  allow: readonly AccountCredentialClass[],
  options: { readonly appSessionOnly?: boolean } = {},
): Promise<CredentialCheckResult> {
  return evaluateCredential(await accounts.authenticate(request), allow, options);
}

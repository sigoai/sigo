import { getOAuthState } from "better-auth/api";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import {
  ACCOUNT_AUTH_PATH,
  ACCOUNT_EXISTS_CODE,
  accountProviderSchema,
  isAllowedWebOrigin,
  MOBILE_SCHEME,
  type AccountProvider,
  type SignInConflict,
  writeSignInConflict,
} from "../contract.ts";
import type { AccountsDatabase, AccountServiceConfig } from "./auth.ts";
import { accounts } from "./schema.ts";
import { accountMethods, freshSession } from "./sign-in-methods.ts";

/**
 * Whether the provider runs the mailbox itself. Google never gives a gmail.com address to a second person, so its
 * word is as good as a sign-in to the account. A company address can pass to a successor, and GitHub keeps an email
 * verified after its mailbox is gone, so those need the account's own sign-in first (ADR-0130).
 */
function ownsMailbox(provider: string | undefined, email: string) {
  return provider === "google" && /^[^@]+@gmail\.com$/i.test(email);
}

const CALLBACK_PREFIX = ACCOUNT_AUTH_PATH + "/callback/";

/** The two ways in which better-auth reports a refused ID token sign-in. */
const refusal = z.union([
  z.object({ code: z.literal(ACCOUNT_EXISTS_CODE) }),
  z.object({ code: z.literal("OAUTH_LINK_ERROR"), message: z.literal("account not linked") }),
]);

// A better-auth instance handles a single Service request. Only the provider's verified
// profile from this callback may replace a placeholder after its identity is written.
export function methodLink(
  db: AccountsDatabase,
  config: AccountServiceConfig,
): {
  session: string | undefined;
  validate(data: {
    user: { id?: string; email?: string; emailVerified?: boolean };
    source: { action?: string; oauth?: { providerId: string } | undefined };
  }): Promise<void | { error: string }>;
  added(data: { userId: string }): Promise<void>;
  /** Completes better-auth's answer: the result of adding a method, or how the existing account signs in. */
  answer(request: Request, response: Response): Promise<Response>;
} {
  let verified: { account: string; email: string } | undefined;
  let notice = "added";
  let methods: SignInConflict["methods"] = [];

  async function refuse(response: Response, provider: AccountProvider) {
    const location = response.headers.get("Location");
    if (location) {
      const target = new URL(location, config.serviceOrigin);
      const error = target.searchParams.get("error");
      // better-auth refuses by itself when either email is unverified.
      if (error !== ACCOUNT_EXISTS_CODE && error !== "account_not_linked") return response;
      target.searchParams.delete("error_description");
      writeSignInConflict(target.searchParams, { provider, methods });
      const headers = new Headers(response.headers);
      headers.set("Location", target.href);
      return new Response(null, { status: response.status, headers });
    }
    if (response.ok) return response;
    const body = refusal.safeParse(
      await response
        .clone()
        .json()
        .catch(() => null),
    );
    if (!body.success) return response;
    return Response.json(
      { code: ACCOUNT_EXISTS_CODE, provider, methods } satisfies SignInConflict & {
        code: string;
      },
      { status: 409, headers: { "Cache-Control": "no-store" } },
    );
  }

  function redirect(headers: Headers) {
    const location = headers.get("Location");
    if (!location) return;
    const target = new URL(location, config.serviceOrigin);
    const phone =
      target.protocol === MOBILE_SCHEME + ":" && target.host === "lark-method" && !target.pathname;
    if (
      (!phone && !isAllowedWebOrigin(config.webOrigin, target.origin)) ||
      target.searchParams.get("methodResult") !== "added"
    )
      return;
    const error = target.searchParams.get("error");
    const outcome =
      error === "account_already_linked_to_different_user"
        ? "identity_taken"
        : error === "sign_in_again"
          ? error
          : error
            ? "failed"
            : notice;
    if (phone) target.searchParams.delete("cookie");
    target.searchParams.delete("error");
    target.searchParams.delete("error_description");
    target.searchParams.set("methodResult", outcome);
    headers.set("Location", target.href);
  }

  return {
    session: undefined,
    async validate({ user, source }) {
      if (source.action !== "link-account") return;
      const state = await getOAuthState();
      if (!state?.link) {
        // Sign-in with a provider whose verified email belongs to an account without that provider.
        if (!user.id || !user.email || !user.emailVerified) return { error: ACCOUNT_EXISTS_CODE };
        if (ownsMailbox(source.oauth?.providerId, user.email)) return;
        methods = await accountMethods(db, config, user.id);
        return { error: ACCOUNT_EXISTS_CODE };
      }
      const session = z.string().safeParse(state.serverContext?.methodSession);
      if (!session.success || !user.id) return { error: "sign_in_again" };
      const [current] = await db
        .select({ email: accounts.email })
        .from(accounts)
        .where(
          and(
            eq(accounts.id, user.id),
            eq(accounts.deleting, false),
            freshSession(db, user.id, session.data),
          ),
        );
      if (!current) return { error: "sign_in_again" };
      if (user.emailVerified && user.email && /@(apple|lark)-sub\.invalid$/i.test(current.email)) {
        verified = { account: user.id, email: user.email.toLowerCase() };
      }
    },
    async added(data) {
      if (!verified || verified.account !== data.userId) return;
      const { account, email } = verified;
      const [changed] = await db
        .update(accounts)
        .set({ email, emailVerified: true, updatedAt: new Date() })
        .where(
          and(
            eq(accounts.id, account),
            sql`(lower(${accounts.email}) like '%@lark-sub.invalid' or lower(${accounts.email}) like '%@apple-sub.invalid')`,
            sql`not exists (select 1 from accounts where lower(email) = ${email})`,
          ),
        )
        .returning({ id: accounts.id });
      if (!changed) notice = "email_taken";
    },
    async answer(request, response) {
      const { pathname } = new URL(request.url);
      // Only Apple signs in with an ID token, on iOS.
      if (pathname === ACCOUNT_AUTH_PATH + "/sign-in/social") return refuse(response, "apple");
      if (!pathname.startsWith(CALLBACK_PREFIX)) return response;
      const provider = accountProviderSchema.safeParse(pathname.slice(CALLBACK_PREFIX.length));
      const answer = provider.success ? await refuse(response, provider.data) : response;
      const headers = new Headers(answer.headers);
      redirect(headers);
      return new Response(answer.body, { status: answer.status, headers });
    },
  };
}

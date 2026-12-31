import { getOAuthState } from "better-auth/api";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { isAllowedWebOrigin, MOBILE_SCHEME } from "../contract.ts";
import type { AccountsDatabase, AccountServiceConfig } from "./auth.ts";
import { accounts } from "./schema.ts";
import { freshSession } from "./sign-in-methods.ts";

// A better-auth instance handles a single Service request. Only the provider's verified
// profile from this callback may replace a placeholder after its identity is written.
export function methodLink(
  db: AccountsDatabase,
  config: AccountServiceConfig,
): {
  session: string | undefined;
  validate(data: {
    user: { id?: string; email?: string; emailVerified?: boolean };
    source: { action?: string };
  }): Promise<void | { error: string }>;
  added(data: { userId: string }): Promise<void>;
  redirect(headers: Headers | undefined): void;
} {
  let verified: { account: string; email: string } | undefined;
  let notice = "added";
  return {
    session: undefined,
    async validate({ user, source }) {
      if (source.action !== "link-account") return;
      const state = await getOAuthState();
      const session = z.string().safeParse(state?.serverContext?.methodSession);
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
    redirect(headers) {
      const location = headers?.get("Location");
      if (!location) return;
      const target = new URL(location, config.serviceOrigin);
      const phone =
        target.protocol === MOBILE_SCHEME + ":" &&
        target.host === "lark-method" &&
        !target.pathname;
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
      headers?.set("Location", target.href);
    },
  };
}

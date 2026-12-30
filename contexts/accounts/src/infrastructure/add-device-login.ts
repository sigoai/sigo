import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";

import {
  ADD_DEVICE_LOGIN_LIFETIME_MS,
  ADD_DEVICE_LOGIN_PATH,
  addDeviceLoginTokenSchema,
} from "../contract.ts";
import { publicEmail } from "./account-profiles.ts";
import { encodeBase64Url } from "./encoding.ts";
import { parseJson } from "./http.ts";

// One-time account sign-in handoff for "Add phone": the desktop issues a token with its session and puts it in a QR code;
// the phone redeems it for a new session on the same account. Only a SHA-256 digest is stored, and redemption uses
// better-auth's atomic consumeVerificationValue (concurrent redemptions allow only one to succeed).
// Unlike the one-time-token plugin (which hands off the issuer's own session), issuing a fresh session prevents signing out on the phone from signing out the desktop.

const tokenBodySchema = z.object({ token: addDeviceLoginTokenSchema });
// Version the short-lived value so older issuers cannot redeem a handoff without the sign-in time.
const IDENTIFIER_PREFIX = "add-device-login:v2:";
const issuerSchema = z.object({
  accountId: z.string().min(1),
  appSession: z.boolean(),
  createdAt: z.int().nonnegative(),
});

async function identifier(token: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return IDENTIFIER_PREFIX + encodeBase64Url(new Uint8Array(digest));
}

function issuer(value: string | undefined) {
  return issuerSchema.safeParse(parseJson(value ?? "")).data;
}

/** better-auth plugin: `issue` (requires session), `redeem` (by token), `cancel` (requires session). */
export function addDeviceLogin(): BetterAuthPlugin {
  return {
    id: "sigo-add-device-login",
    endpoints: {
      issueAddDeviceLogin: createAuthEndpoint(
        `${ADD_DEVICE_LOGIN_PATH}/issue`,
        { method: "POST", use: [sessionMiddleware] },
        async (ctx) => {
          const token = encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
          const expiresAt = Date.now() + ADD_DEVICE_LOGIN_LIFETIME_MS;
          await ctx.context.internalAdapter.createVerificationValue({
            identifier: await identifier(token),
            value: JSON.stringify({
              accountId: ctx.context.session.user.id,
              appSession:
                "appSession" in ctx.context.session.session &&
                ctx.context.session.session.appSession === true,
              createdAt: ctx.context.session.session.createdAt.getTime(),
            }),
            expiresAt: new Date(expiresAt),
          });
          return ctx.json({ token, expiresAt });
        },
      ),
      previewAddDeviceLogin: createAuthEndpoint(
        `${ADD_DEVICE_LOGIN_PATH}/preview`,
        { method: "POST", body: tokenBodySchema },
        async (ctx) => {
          const pending = await ctx.context.internalAdapter.findVerificationValue(
            await identifier(ctx.body.token),
          );
          const source = issuer(pending?.value);
          const user =
            source && pending && pending.expiresAt.getTime() > Date.now()
              ? await ctx.context.internalAdapter.findUserById(source.accountId)
              : null;
          if (!user) throw ctx.error("UNAUTHORIZED", { message: "Invalid add-device login." });
          ctx.setHeader("Cache-Control", "no-store");
          return ctx.json({ id: user.id, name: user.name });
        },
      ),
      redeemAddDeviceLogin: createAuthEndpoint(
        `${ADD_DEVICE_LOGIN_PATH}/redeem`,
        { method: "POST", body: tokenBodySchema },
        async (ctx) => {
          // Expired rows are also deleted and return null so tokens cannot be replayed after expiration.
          const consumed = await ctx.context.internalAdapter.consumeVerificationValue(
            await identifier(ctx.body.token),
          );
          const source = issuer(consumed?.value);
          if (!source) throw ctx.error("UNAUTHORIZED", { message: "Invalid add-device login." });
          const user = await ctx.context.internalAdapter.findUserById(source.accountId);
          if (!user) throw ctx.error("UNAUTHORIZED", { message: "Invalid add-device login." });
          const session = await ctx.context.internalAdapter.createSession(
            user.id,
            false,
            { appSession: source.appSession, createdAt: new Date(source.createdAt) },
            true,
          );
          await setSessionCookie(ctx, { session, user });
          return ctx.json({
            user: { id: user.id, name: user.name, email: publicEmail(user.email) },
          });
        },
      ),
      cancelAddDeviceLogin: createAuthEndpoint(
        `${ADD_DEVICE_LOGIN_PATH}/cancel`,
        { method: "POST", body: tokenBodySchema, use: [sessionMiddleware] },
        async (ctx) => {
          const key = await identifier(ctx.body.token);
          const found = await ctx.context.internalAdapter.findVerificationValue(key);
          // Only tokens issued by the caller's own account may be cancelled; missing or already-used tokens also count as cancelled.
          const accountId = ctx.context.session.user.id;
          if (issuer(found?.value)?.accountId === accountId)
            await ctx.context.internalAdapter.consumeVerificationValue(key);
          return ctx.json({ cancelled: true });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}

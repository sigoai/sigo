import { createHash } from "node:crypto";

import { z } from "zod";

const exchange = z.strictObject({
  grant_type: z.literal("authorization_code"),
  client_id: z.string(),
  client_secret: z.string(),
  redirect_uri: z.url(),
  code: z.string(),
  code_verifier: z.string().min(43).max(128),
});

// Miniflare outboundService. Only a one-use code issued for this app, redirect and PKCE challenge can mint a token.
export function fakeLark(appIds = ["cli_example"]) {
  const codes = new Map<string, URLSearchParams>();
  const tokens = new Set<string>();
  let profile: Record<string, unknown> = {
    open_id: "ou_ada",
    tenant_key: "tenant_acme",
    email: "other@example.test",
  };

  let secret = "test-application-key";
  return {
    setUser(openId: string, tenantKey = "tenant_acme", name?: unknown) {
      profile = { ...profile, open_id: openId, tenant_key: tenantKey, name };
    },
    setSecret(value: string) {
      secret = value;
    },
    authorize(href: string) {
      const url = new URL(href);
      const fields = url.searchParams;
      const callback = new URL(z.url().parse(fields.get("redirect_uri")));
      if (
        url.origin !== "https://accounts.larksuite.com" ||
        url.pathname !== "/oauth/v3/authorize" ||
        !appIds.includes(fields.get("client_id") ?? "") ||
        fields.get("response_type") !== "code" ||
        fields.get("code_challenge_method") !== "S256" ||
        fields.has("scope")
      ) {
        throw new Error("Unexpected Lark authorization request");
      }
      const code = crypto.randomUUID();
      codes.set(code, fields);
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", z.string().parse(fields.get("state")));
      return callback.pathname + callback.search;
    },
    async outbound(request: Request) {
      const { href } = new URL(request.url);
      if (href === "https://open.larksuite.com/open-apis/auth/v3/app_access_token/internal") {
        const body = z
          .object({ app_id: z.string(), app_secret: z.string() })
          .parse(await request.json());
        if (!appIds.includes(body.app_id))
          return Response.json({ code: 10014, msg: "app id not found" });
        if (body.app_secret !== secret)
          return Response.json({ code: 10014, msg: "app secret invalid " + body.app_secret });
        return Response.json({ code: 0, app_access_token: "app-token" });
      }
      if (href === "https://accounts.larksuite.com/oauth/v3/token") {
        const body = exchange.parse(await request.json());
        const fields = codes.get(body.code);
        codes.delete(body.code);
        const challenge = createHash("sha256").update(body.code_verifier).digest("base64url");
        if (
          !fields ||
          body.client_id !== fields.get("client_id") ||
          body.client_secret !== secret ||
          fields.get("code_challenge") !== challenge ||
          fields.get("redirect_uri") !== body.redirect_uri
        ) {
          return Response.json({ code: 20002, error: "invalid_client" });
        }
        const access_token = crypto.randomUUID();
        tokens.add(access_token);
        return Response.json({ code: 0, access_token });
      }
      if (href === "https://open.larksuite.com/open-apis/authen/v1/user_info") {
        const token = request.headers.get("Authorization")?.replace(/^Bearer /, "");
        if (!token || !tokens.delete(token)) return new Response(null, { status: 401 });
        return Response.json({
          code: 0,
          data: profile,
        });
      }
      return new Response(null, { status: 404 });
    },
  };
}

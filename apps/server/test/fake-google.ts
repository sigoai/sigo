// Google OAuth fake: acts as a Miniflare outboundService to intercept the token exchange. Google puts the profile in the
// ID token of that answer, which the better-auth provider reads without another request.

export interface FakeGoogleUser {
  sub: string;
  name: string;
  email: string;
  emailVerified?: boolean;
}

export function fakeGoogle(user: FakeGoogleUser) {
  const codes = new Set<string>();
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return {
    /** Simulate user approval on the Google page: issue an authorization code. */
    authorize(code = crypto.randomUUID()) {
      codes.add(code);
      return code;
    },
    async outbound(request: Request): Promise<Response> {
      if (request.url !== "https://oauth2.googleapis.com/token")
        return new Response(null, { status: 404 });
      const code = new URLSearchParams(await request.text()).get("code");
      if (!code || !codes.delete(code))
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      const { emailVerified = true, ...profile } = user;
      return Response.json({
        access_token: "ya29." + code,
        token_type: "Bearer",
        id_token: [
          part({ alg: "RS256" }),
          part({ ...profile, email_verified: emailVerified }),
          "x",
        ].join("."),
      });
    },
  };
}

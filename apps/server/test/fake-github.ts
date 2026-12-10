// GitHub OAuth fake: acts as a Miniflare outboundService to intercept Worker requests to GitHub.
// Implements only the three endpoints used by the better-auth GitHub provider: token exchange, user profile, and user emails.

export interface FakeGitHubUser {
  id: number;
  login: string;
  name: string;
  email: string;
  /** Optional avatar URL returned as GitHub `avatar_url`. */
  avatarUrl?: string;
  /** Whether GitHub marks the primary email as verified; better-auth only auto-links existing accounts by verified email. */
  emailVerified?: boolean;
}

export const DEFAULT_GITHUB_USER: FakeGitHubUser = {
  id: 4242,
  login: "ada",
  name: "Ada Lovelace",
  email: "ada@example.test",
};

export const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";

export function fakeGitHub(user: FakeGitHubUser = DEFAULT_GITHUB_USER) {
  const codes = new Set<string>();
  return {
    /** Simulate user approval on the GitHub authorization page: issue an authorization code. */
    authorize(code = crypto.randomUUID()) {
      codes.add(code);
      return code;
    },
    async outbound(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (url.href === "https://github.com/login/oauth/access_token") {
        const body = new URLSearchParams(await request.text());
        const code = body.get("code");
        if (!code || !codes.delete(code))
          return Response.json({ error: "bad_verification_code" }, { status: 200 });
        return Response.json({ access_token: "gho_" + code, token_type: "bearer", scope: "" });
      }
      if (!request.headers.get("authorization")?.startsWith("Bearer gho_"))
        return new Response(null, { status: 401 });
      if (url.href === "https://api.github.com/user")
        return Response.json({
          id: user.id,
          login: user.login,
          name: user.name,
          email: null,
          ...(user.avatarUrl && { avatar_url: user.avatarUrl }),
        });
      if (url.href === "https://api.github.com/user/emails")
        return Response.json([
          { email: user.email, primary: true, verified: user.emailVerified ?? true },
        ]);
      return new Response(null, { status: 404 });
    },
  };
}

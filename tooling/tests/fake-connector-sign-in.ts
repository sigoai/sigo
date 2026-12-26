import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { z } from "zod";

/** The authorization server of a fake connector service, with a page where the owner answers. */
export interface FakeSignIn {
  /** Every client that registered itself. */
  readonly registrations: readonly unknown[];
  /** Codes and tokens that this service gave out. */
  readonly secrets: readonly string[];
  /** Answers a request that belongs to the sign-in, or a call without a token from here. */
  answer(request: IncomingMessage, body: string, response: ServerResponse): boolean;
}

const registrationSchema = z.looseObject({
  client_name: z.string(),
  redirect_uris: z.array(z.string()).length(1),
});

/**
 * Metadata, dynamic registration, a consent page and a token endpoint that checks PKCE, the
 * resource and the redirect address. The Rust twin is `test_support/sign_in.rs`.
 */
export function createFakeSignIn(origin: string): FakeSignIn {
  const registrations: z.infer<typeof registrationSchema>[] = [];
  const secrets: string[] = [];
  const tokens = new Set<string>();
  const codes = new Map<string, URLSearchParams>();
  const resource = `${origin}/mcp`;

  function json(response: ServerResponse, status: number, body: unknown) {
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  }

  function consentPage(asked: URLSearchParams): string {
    const client = registrations[Number(asked.get("client_id")?.replace("client-", "")) - 1];
    const redirect = asked.get("redirect_uri") ?? "";
    if (!client?.redirect_uris.includes(redirect) || asked.get("resource") !== resource)
      return "<h1>Unknown client</h1>";
    const back = (answer: Record<string, string>) => {
      const url = new URL(redirect);
      const params = { ...answer, state: asked.get("state") ?? "", iss: origin };
      for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
      return url.href.replaceAll("&", "&amp;");
    };
    const code = `code-${randomUUID()}`;
    codes.set(code, asked);
    secrets.push(code);
    return `<h1>${client.client_name} wants to use Fake Linear</h1>
      <a href="${back({ code })}">Allow</a> <a href="${back({ error: "access_denied" })}">Deny</a>`;
  }

  function exchange(form: URLSearchParams, response: ServerResponse) {
    const asked = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? "");
    const challenge = createHash("sha256")
      .update(form.get("code_verifier") ?? "")
      .digest("base64url");
    const same = ["client_id", "redirect_uri", "resource"].every(
      (name) => asked?.get(name) === form.get(name),
    );
    if (!asked || !same || asked.get("code_challenge") !== challenge) {
      json(response, 400, { error: "invalid_grant" });
      return;
    }
    const [access, refresh] = [`access-${randomUUID()}`, `refresh-${randomUUID()}`];
    tokens.add(access);
    secrets.push(access, refresh);
    json(response, 200, {
      access_token: access,
      refresh_token: refresh,
      token_type: "bearer",
      expires_in: 3600,
    });
  }

  return {
    registrations,
    secrets,
    answer(request, body, response) {
      const url = new URL(request.url ?? "/", origin);
      switch (url.pathname) {
        case "/mcp": {
          const token = request.headers.authorization?.replace(/^Bearer /, "");
          if (token && tokens.has(token)) return false;
          const metadata = `${origin}/.well-known/oauth-protected-resource/mcp`;
          response.setHeader("WWW-Authenticate", `Bearer resource_metadata="${metadata}"`);
          json(response, 401, { error: "invalid_token" });
          return true;
        }
        case "/.well-known/oauth-protected-resource/mcp":
          json(response, 200, { resource, authorization_servers: [origin] });
          return true;
        case "/.well-known/oauth-authorization-server":
          json(response, 200, {
            issuer: origin,
            authorization_endpoint: `${origin}/authorize`,
            token_endpoint: `${origin}/token`,
            registration_endpoint: `${origin}/register`,
            code_challenge_methods_supported: ["S256"],
            token_endpoint_auth_methods_supported: ["none"],
            authorization_response_iss_parameter_supported: true,
            // A self-hosted account service is not asked for its document.
            client_id_metadata_document_supported: true,
          });
          return true;
        case "/register": {
          const client = registrationSchema.parse(JSON.parse(body));
          registrations.push(client);
          json(response, 201, { ...client, client_id: `client-${registrations.length}` });
          return true;
        }
        case "/authorize":
          response
            .writeHead(200, { "Content-Type": "text/html" })
            .end(consentPage(url.searchParams));
          return true;
        case "/token":
          exchange(new URLSearchParams(body), response);
          return true;
        default:
          json(response, 404, {});
          return true;
      }
    },
  };
}

import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";

import type { FakeSignIn } from "./fake-connector-sign-in.ts";

/**
 * The device flow of a fake connector service at the paths of GitHub, with the page where the owner
 * enters the code and the one where the app is installed. Errors come with HTTP 200, as from GitHub. The Rust twin is
 * `test_support/device.rs`.
 */
export function createFakeDeviceSignIn(origin: string): FakeSignIn {
  const secrets: string[] = [];
  const tokens = new Set<string>();
  /** Access token by the refresh token that came with it. */
  const signIns = new Map<string, string>();
  let refreshes = 0;
  let installed = false;
  /** By user code: the device code, and whether the owner entered it. */
  const codes = new Map<string, { readonly deviceCode: string; allowed: boolean }>();

  function json(response: ServerResponse, status: number, body: unknown) {
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  }

  function page(response: ServerResponse, html: string) {
    response.writeHead(200, { "Content-Type": "text/html" }).end(html);
  }

  function tokenFor(form: URLSearchParams): Record<string, unknown> {
    if (form.has("client_secret")) return { error: "incorrect_client_credentials" };
    if (form.get("grant_type") === "refresh_token") {
      const old = signIns.get(form.get("refresh_token") ?? "");
      if (old === undefined) return { error: "bad_refresh_token" };
      signIns.delete(form.get("refresh_token") ?? "");
      tokens.delete(old);
      refreshes += 1;
      return issue();
    }
    const code = [...codes.values()].find((one) => one.deviceCode === form.get("device_code"));
    if (!code) return { error: "incorrect_device_code" };
    if (!code.allowed) return { error: "authorization_pending" };
    return issue();
  }

  function issue(): Record<string, unknown> {
    const [access, refresh] = [`access-${randomUUID()}`, `refresh-${randomUUID()}`];
    tokens.add(access);
    secrets.push(access, refresh);
    signIns.set(refresh, access);
    return {
      access_token: access,
      refresh_token: refresh,
      token_type: "bearer",
      expires_in: 28_800,
      scope: "",
    };
  }

  return {
    registrations: [],
    secrets,
    // The service has no endpoint that Sigo could ask.
    revocations: [],
    revocationFails: false,
    get refreshes() {
      return refreshes;
    },
    expireAccessTokens: () => tokens.clear(),
    endSignIns() {
      tokens.clear();
      signIns.clear();
    },
    answer(request, body, response) {
      const form = new URLSearchParams(body);
      switch (new URL(request.url ?? "/", origin).pathname) {
        case "/mcp": {
          const token = request.headers.authorization?.replace(/^Bearer /, "");
          if (token && tokens.has(token)) return false;
          json(response, 401, { error: "invalid_token" });
          return true;
        }
        case "/login/device/code": {
          const userCode = `WDJB-000${codes.size + 1}`;
          const deviceCode = `device-code-${randomUUID()}`;
          secrets.push(deviceCode);
          codes.set(userCode, { deviceCode, allowed: false });
          json(response, 200, {
            device_code: deviceCode,
            user_code: userCode,
            verification_uri: `${origin}/login/device`,
            expires_in: 899,
            interval: 1,
          });
          return true;
        }
        case "/user/installations": {
          const token = request.headers.authorization?.replace(/^Bearer /, "");
          if (tokens.has(token ?? "")) json(response, 200, { total_count: installed ? 1 : 0 });
          else json(response, 401, {});
          return true;
        }
        case "/apps/sigoai/installations/new":
          if (request.method === "POST") installed = true;
          page(
            response,
            installed
              ? "<h1>Sigo is installed</h1>"
              : `<h1>Install Sigo</h1><form method="post"><button>Install</button></form>`,
          );
          return true;
        case "/login/oauth/access_token":
          json(response, 200, tokenFor(form));
          return true;
        case "/login/device": {
          const code = codes.get(form.get("code") ?? "");
          if (code) code.allowed = true;
          page(
            response,
            code
              ? "<h1>Your device is connected</h1>"
              : `<h1>Device activation</h1><form method="post"><label>Code <input name="code"></label>
                 <button>Authorize Sigo</button></form>`,
          );
          return true;
        }
        default:
          json(response, 404, {});
          return true;
      }
    },
  };
}

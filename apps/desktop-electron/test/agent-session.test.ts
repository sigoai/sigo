import { createServer } from "node:http";

import { generatePersonalAccessToken } from "@sigo/accounts/contract";
import { describe, expect, it } from "vitest";

import {
  agentExpiryWarning,
  agentFailureMessage,
  agentReadyLine,
  readAgentLaunch,
  signInWithToken,
} from "../src/agent-session.ts";

// Agent mode (`pnpm dev:desktop --agent`, SIGO-538): only unpackaged launches with `--agent` sign in with SIGO_TOKEN.

const DAY_MS = 24 * 60 * 60 * 1000;
const argv = ["/path/to/Electron", "/repo/apps/desktop-electron", "--agent"];

describe("readAgentLaunch", () => {
  it("is off without --agent even when SIGO_TOKEN is set", () => {
    const token = generatePersonalAccessToken();
    expect(readAgentLaunch(argv.slice(0, 2), { SIGO_TOKEN: token }, false)).toBeUndefined();
  });

  it("ignores --agent and SIGO_TOKEN in packaged builds", () => {
    const token = generatePersonalAccessToken();
    expect(readAgentLaunch(argv, { SIGO_TOKEN: token }, true)).toBeUndefined();
  });

  it("defaults to the staging Service", () => {
    const token = generatePersonalAccessToken();
    const launch = readAgentLaunch(argv, { SIGO_TOKEN: token }, false);
    expect(launch).toEqual({ ok: true, service: new URL("https://api.staging.sigo.sh"), token });
  });

  it("lets SIGO_SERVICE_ORIGIN override the Service", () => {
    const token = generatePersonalAccessToken();
    const launch = readAgentLaunch(
      argv,
      { SIGO_TOKEN: token, SIGO_SERVICE_ORIGIN: "http://127.0.0.1:8787" },
      false,
    );
    expect(launch).toMatchObject({ ok: true, service: new URL("http://127.0.0.1:8787") });
  });

  it("fails when SIGO_TOKEN is missing", () => {
    expect(readAgentLaunch(argv, {}, false)).toEqual({ ok: false, reason: "missing_token" });
    expect(readAgentLaunch(argv, { SIGO_TOKEN: "  " }, false)).toEqual({
      ok: false,
      reason: "missing_token",
    });
  });

  it("fails when SIGO_TOKEN is not a personal access token", () => {
    expect(readAgentLaunch(argv, { SIGO_TOKEN: "sigo_pat_short" }, false)).toEqual({
      ok: false,
      reason: "malformed_token",
    });
  });

  it("fails when SIGO_SERVICE_ORIGIN is not an origin", () => {
    const token = generatePersonalAccessToken();
    expect(
      readAgentLaunch(argv, { SIGO_TOKEN: token, SIGO_SERVICE_ORIGIN: "not a url" }, false),
    ).toEqual({ ok: false, reason: "invalid_service" });
  });
});

describe("agentExpiryWarning", () => {
  const now = Date.UTC(2026, 11, 9);

  it("rounds a partial last day up to one day", () => {
    expect(agentExpiryWarning(now + 60 * 60 * 1000, now)).toBe(
      "WARN SIGO_TOKEN expires in 1 day (2026-12-09T01:00:00.000Z); create a new token in Settings.",
    );
  });

  it("warns when the token expires within 7 days", () => {
    expect(agentExpiryWarning(now + 3 * DAY_MS, now)).toBe(
      "WARN SIGO_TOKEN expires in 3 days (2026-12-12T00:00:00.000Z); create a new token in Settings.",
    );
  });

  it("stays quiet for later expiry or No expiry", () => {
    expect(agentExpiryWarning(now + 8 * DAY_MS, now)).toBeUndefined();
    expect(agentExpiryWarning(null, now)).toBeUndefined();
  });
});

describe("agentReadyLine", () => {
  it("prints service, account id and CDP endpoint on one line, never the email", () => {
    const line = agentReadyLine({
      service: new URL("https://api.staging.sigo.sh"),
      account: { id: "account-1", name: "Ada", email: "ada@example.com" },
      cdp: "http://127.0.0.1:9333",
    });
    expect(line).toBe(
      "READY service=https://api.staging.sigo.sh account=account-1 cdp=http://127.0.0.1:9333",
    );
    expect(line).not.toContain("ada@example.com");
  });
});

describe("signInWithToken", () => {
  async function serve(status: number) {
    const server = createServer((_request, response) => {
      response.writeHead(status, { "Content-Type": "application/json", "Retry-After": "60" });
      response.end(JSON.stringify({ code: "PERSONAL_ACCESS_TOKEN_RATE_LIMITED" }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No port.");
    return { service: new URL(`http://127.0.0.1:${address.port}`), server };
  }

  it("reports a 429 as rate limited, not as a rejected token", async () => {
    const { service, server } = await serve(429);
    try {
      const result = await signInWithToken(service, generatePersonalAccessToken());
      expect(result).toEqual({ ok: false, reason: "rate_limited" });
      expect(agentFailureMessage("rate_limited", service)).toBe(
        `ERROR ${service.origin} is rate limiting sign-in attempts from this address; retry in a minute.`,
      );
    } finally {
      server.close();
    }
  });

  it("reports another failure status as a Service error, not as a rejected token", async () => {
    const { service, server } = await serve(500);
    try {
      expect(await signInWithToken(service, generatePersonalAccessToken())).toEqual({
        ok: false,
        reason: "service_error",
      });
      expect(agentFailureMessage("service_error", service)).toBe(
        `ERROR ${service.origin} could not verify SIGO_TOKEN right now; try again later.`,
      );
    } finally {
      server.close();
    }
  });

  it("reports a 401 as a rejected token", async () => {
    const { service, server } = await serve(401);
    try {
      expect(await signInWithToken(service, generatePersonalAccessToken())).toEqual({
        ok: false,
        reason: "rejected",
      });
    } finally {
      server.close();
    }
  });
});

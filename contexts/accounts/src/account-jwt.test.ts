import { describe, expect, test } from "vitest";

import { DESKTOP_WEB_SURFACE_ORIGIN, isAllowedWebOrigin } from "./contract.ts";
import { accountJwtClaims, verifyAccountJwt } from "./infrastructure/account-jwt.ts";
import {
  ANY_ACCOUNT_CREDENTIAL,
  evaluateCredential,
  SESSION_ONLY_CREDENTIAL,
  SESSION_OR_JWT_CREDENTIAL,
  SESSION_OR_PAT_CREDENTIAL,
  type AuthenticatedAccount,
} from "./infrastructure/credential.ts";
import { WebCors } from "./infrastructure/http.ts";

function encodeSegment(value: object): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function fakeJwt(header: object, payload: object = { sub: "acc-1" }): string {
  return `${encodeSegment(header)}.${encodeSegment(payload)}.c2lnbmF0dXJl`;
}

describe("DESKTOP_WEB_SURFACE_ORIGIN and WebCors", () => {
  test("WebCors admits sigo-app://web while isAllowedWebOrigin rejects it", () => {
    expect(DESKTOP_WEB_SURFACE_ORIGIN).toBe("sigo-app://web");
    expect(isAllowedWebOrigin("https://web.test", DESKTOP_WEB_SURFACE_ORIGIN)).toBe(false);

    const cors = new WebCors("https://web.test");
    const allowedReq = new Request("https://service.test/v1/workspaces", {
      method: "OPTIONS",
      headers: { Origin: DESKTOP_WEB_SURFACE_ORIGIN },
    });
    const preflight = cors.preflight(allowedReq, {
      methods: "GET, POST",
      headers: "Authorization, Content-Type",
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(DESKTOP_WEB_SURFACE_ORIGIN);
    expect(cors.headers(allowedReq)).toEqual({
      "Access-Control-Allow-Origin": DESKTOP_WEB_SURFACE_ORIGIN,
      Vary: "Origin",
    });

    for (const evil of ["sigo-app://evil", "sigo-app://web.evil.test", "https://evil.test"]) {
      const deniedReq = new Request("https://service.test/v1/workspaces", {
        method: "OPTIONS",
        headers: { Origin: evil },
      });
      expect(cors.preflight(deniedReq, { methods: "GET", headers: "Authorization" }).status).toBe(
        403,
      );
      expect(cors.headers(deniedReq)).toEqual({});
    }
  });
});

describe("verifyAccountJwt", () => {
  const futureExp = Math.floor(Date.now() / 1000) + 600;
  const pastExp = Math.floor(Date.now() / 1000) - 60;
  const issuedAt = Math.floor(Date.now() / 1000) - 10;

  test("accepts valid compact JWS with kid and absent or jwt typ", async () => {
    for (const header of [
      { alg: "EdDSA", kid: "k1" },
      { alg: "EdDSA", kid: "k1", typ: "JWT" },
      { alg: "EdDSA", kid: "k1", typ: "jwt" },
    ]) {
      const token = fakeJwt(header);
      const verified = await verifyAccountJwt(
        async () => ({
          sub: "acc-1",
          exp: futureExp,
          iat: issuedAt,
          credential_source: "app_session",
        }),
        token,
      );
      expect(verified).toEqual({
        account: { accountId: "acc-1", credentialClass: "account_jwt", appSession: true },
        expiresAt: new Date(futureExp * 1000),
        issuedAt: new Date(issuedAt * 1000),
      });
    }
  });

  test("records app provenance only for a JWT minted from an app session", async () => {
    const minted = [
      { session: { id: "s1", appSession: true }, appSession: true },
      { session: { id: "s2", appSession: false }, appSession: false },
      { session: { id: "s3" }, appSession: false },
    ];
    for (const { session, appSession } of minted) {
      const verified = await verifyAccountJwt(
        async () => ({ sub: "acc-1", exp: futureExp, ...accountJwtClaims(session) }),
        fakeJwt({ alg: "EdDSA", kid: "k1" }),
      );
      expect(verified?.account).toEqual({
        accountId: "acc-1",
        credentialClass: "account_jwt",
        appSession,
      });
    }
  });

  test("classifies any source other than a session as minted from a personal access token", async () => {
    for (const source of [
      {},
      { credential_source: "personal_access_token" },
      { credential_source: "future" },
      { credential_source: null },
    ]) {
      const verified = await verifyAccountJwt(
        async () => ({ sub: "acc-1", exp: futureExp, ...source }),
        fakeJwt({ alg: "EdDSA", kid: "k1" }),
      );
      expect(verified?.account).toMatchObject({
        credentialClass: "personal_access_token_jwt",
        appSession: false,
      });
    }
  });

  test("rejects non-JWS format, missing kid, and non-JWT typ before signature check", async () => {
    let verifyCalled = false;
    const verifyRaw = async () => {
      verifyCalled = true;
      return { sub: "acc-1", exp: futureExp };
    };

    const rejected = [
      "not-a-jwt",
      "raw.hmac",
      "a.b.c.d",
      fakeJwt({ alg: "EdDSA" }),
      fakeJwt({ alg: "EdDSA", kid: "" }),
      fakeJwt({ alg: "EdDSA", kid: "k1", typ: "sigo-grant+jwt" }),
      fakeJwt({ alg: "EdDSA", kid: "k1", typ: "at+jwt" }),
      "not-json.eyJzdWIiOiIxIn0.sig",
    ];
    for (const candidate of rejected) {
      expect(await verifyAccountJwt(verifyRaw, candidate)).toBeUndefined();
    }
    expect(verifyCalled).toBe(false);
  });

  test("rejects missing exp, expired exp, missing sub, or verifier failure", async () => {
    const token = fakeJwt({ alg: "EdDSA", kid: "k1" });
    expect(await verifyAccountJwt(async () => ({ sub: "acc-1" }), token)).toBeUndefined();
    expect(
      await verifyAccountJwt(async () => ({ sub: "acc-1", exp: pastExp }), token),
    ).toBeUndefined();
    expect(await verifyAccountJwt(async () => ({ exp: futureExp }), token)).toBeUndefined();
    expect(
      await verifyAccountJwt(async () => ({ sub: "", exp: futureExp }), token),
    ).toBeUndefined();
    expect(await verifyAccountJwt(async () => null, token)).toBeUndefined();
    expect(
      await verifyAccountJwt(async () => {
        throw new Error("bad sig");
      }, token),
    ).toBeUndefined();
  });
});

describe("evaluateCredential", () => {
  const appSession: AuthenticatedAccount = {
    accountId: "acc-1",
    credentialClass: "session",
    appSession: true,
  };
  const cliSession: AuthenticatedAccount = {
    accountId: "acc-1",
    credentialClass: "session",
    appSession: false,
  };
  const pat: AuthenticatedAccount = {
    accountId: "acc-1",
    credentialClass: "personal_access_token",
    appSession: false,
  };
  const appJwt: AuthenticatedAccount = {
    accountId: "acc-1",
    credentialClass: "account_jwt",
    appSession: true,
  };
  const jwt: AuthenticatedAccount = {
    accountId: "acc-1",
    credentialClass: "account_jwt",
    appSession: false,
  };

  test("a JWT minted from a personal access token passes only where both the token and an Account JWT pass", () => {
    const patJwt: AuthenticatedAccount = {
      accountId: "acc-1",
      credentialClass: "personal_access_token_jwt",
      appSession: false,
    };
    expect(evaluateCredential(patJwt, ANY_ACCOUNT_CREDENTIAL).ok).toBe(true);
    for (const allow of [
      SESSION_OR_PAT_CREDENTIAL,
      SESSION_OR_JWT_CREDENTIAL,
      SESSION_ONLY_CREDENTIAL,
    ])
      expect(evaluateCredential(patJwt, allow).ok).toBe(false);
  });

  test("enforces non-hierarchical allowed credential sets and appSessionOnly", () => {
    expect(evaluateCredential(undefined, ANY_ACCOUNT_CREDENTIAL)).toEqual({
      ok: false,
      reason: "unauthenticated",
    });

    expect(evaluateCredential(appSession, ANY_ACCOUNT_CREDENTIAL).ok).toBe(true);
    expect(evaluateCredential(pat, ANY_ACCOUNT_CREDENTIAL).ok).toBe(true);
    expect(evaluateCredential(jwt, ANY_ACCOUNT_CREDENTIAL).ok).toBe(true);

    // Inverse PAT vs Account JWT sets
    expect(evaluateCredential(pat, SESSION_OR_PAT_CREDENTIAL).ok).toBe(true);
    expect(evaluateCredential(jwt, SESSION_OR_PAT_CREDENTIAL)).toEqual({
      ok: false,
      reason: "forbidden",
      account: jwt,
    });

    expect(evaluateCredential(jwt, SESSION_OR_JWT_CREDENTIAL).ok).toBe(true);
    expect(evaluateCredential(pat, SESSION_OR_JWT_CREDENTIAL)).toEqual({
      ok: false,
      reason: "forbidden",
      account: pat,
    });

    // Session-only and app-session-only
    expect(evaluateCredential(cliSession, SESSION_ONLY_CREDENTIAL).ok).toBe(true);
    expect(evaluateCredential(pat, SESSION_ONLY_CREDENTIAL).ok).toBe(false);
    expect(evaluateCredential(jwt, SESSION_ONLY_CREDENTIAL).ok).toBe(false);

    expect(
      evaluateCredential(appSession, SESSION_ONLY_CREDENTIAL, { appSessionOnly: true }).ok,
    ).toBe(true);
    expect(
      evaluateCredential(cliSession, SESSION_ONLY_CREDENTIAL, { appSessionOnly: true }),
    ).toEqual({
      ok: false,
      reason: "forbidden",
      account: cliSession,
    });
    expect(evaluateCredential(appJwt, SESSION_ONLY_CREDENTIAL, { appSessionOnly: true }).ok).toBe(
      false,
    );
    expect(evaluateCredential(appJwt, SESSION_OR_JWT_CREDENTIAL, { appSessionOnly: true }).ok).toBe(
      true,
    );
    expect(evaluateCredential(jwt, SESSION_OR_JWT_CREDENTIAL, { appSessionOnly: true }).ok).toBe(
      false,
    );
    expect(evaluateCredential(jwt, SESSION_ONLY_CREDENTIAL, { appSessionOnly: true })).toEqual({
      ok: false,
      reason: "forbidden",
      account: jwt,
    });
  });
});

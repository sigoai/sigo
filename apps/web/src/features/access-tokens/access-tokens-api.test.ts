import { describe, expect, test } from "vitest";

import {
  AccessTokenLimitReached,
  AccessTokenRequestFailed,
  createAccessTokensApi,
} from "./access-tokens-api.ts";

// Personal access token management over the Account Service (`/api/auth/personal-access-token/*`), driven through the
// injected fetch the Web shell (Bearer) and Desktop (main-process proxy) both provide.

const ORIGIN = "https://service.test";
// Assembled from parts so the source never holds a contiguous token the secret scanner would flag.
const TOKEN = ["sigo", "pat", "Ab3xK9mQ2vLr7TzW4nYp8sHc1dFg6j0eXq2B"].join("_");

interface Call {
  readonly method: string;
  readonly url: string;
  readonly body: string;
}

function recording(reply: (call: Call) => Response) {
  const calls: Call[] = [];
  const api = createAccessTokensApi({
    origin: ORIGIN,
    fetch: async (request) => {
      const call = { method: request.method, url: request.url, body: await request.text() };
      calls.push(call);
      return reply(call);
    },
  });
  return { api, calls };
}

const listed = {
  id: "tok_1",
  name: "GitHub Actions deploy",
  displayPrefix: "sigo_pat_Ab3x",
  expiresAt: 1_800_000_000_000,
  lastUsedAt: null,
  createdAt: 1_790_000_000_000,
};

describe("createAccessTokensApi", () => {
  test("list reads the account's tokens newest first as the Service returns them", async () => {
    const { api, calls } = recording(() => Response.json({ tokens: [listed] }));
    expect(await api.list()).toEqual([listed]);
    expect(calls).toEqual([
      { method: "GET", url: `${ORIGIN}/api/auth/personal-access-token/list`, body: "" },
    ]);
  });

  test("create sends the name and expiration and returns the full token once", async () => {
    const { api, calls } = recording(() =>
      Response.json({ ...listed, lastUsedAt: undefined, token: TOKEN }),
    );
    const created = await api.create({ name: "GitHub Actions deploy", expiresInDays: 90 });
    expect(created.token).toBe(TOKEN);
    expect(calls).toEqual([
      {
        method: "POST",
        url: `${ORIGIN}/api/auth/personal-access-token/create`,
        body: JSON.stringify({ name: "GitHub Actions deploy", expiresInDays: 90 }),
      },
    ]);
  });

  test("create at the 50-token limit fails with AccessTokenLimitReached", async () => {
    const { api } = recording(() =>
      Response.json({ code: "PERSONAL_ACCESS_TOKEN_LIMIT_REACHED" }, { status: 409 }),
    );
    await expect(api.create({ name: "one more", expiresInDays: null })).rejects.toBeInstanceOf(
      AccessTokenLimitReached,
    );
  });

  test("other failures and malformed replies fail with AccessTokenRequestFailed", async () => {
    const failing = recording(() => Response.json({ code: "UNAUTHORIZED" }, { status: 401 }));
    await expect(failing.api.list()).rejects.toMatchObject({ status: 401 });
    const malformed = recording(() => Response.json({ tokens: [{ id: 1 }] }));
    await expect(malformed.api.list()).rejects.toBeInstanceOf(AccessTokenRequestFailed);
  });

  test("revoke posts the token id", async () => {
    const { api, calls } = recording(() => Response.json({ revoked: true }));
    await api.revoke("tok_1");
    expect(calls).toEqual([
      {
        method: "POST",
        url: `${ORIGIN}/api/auth/personal-access-token/revoke`,
        body: JSON.stringify({ id: "tok_1" }),
      },
    ]);
  });
});

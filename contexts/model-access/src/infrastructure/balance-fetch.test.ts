import { describe, expect, it } from "vitest";

import { fetchCredentialBalance } from "./balance-fetch.ts";

describe("fetchCredentialBalance (SIGO-805)", () => {
  it("returns unsupported without calling fetch for providers that do not expose balance", async () => {
    let calls = 0;
    const result = await fetchCredentialBalance({
      credentialId: "cred_anth",
      provider: "anthropic",
      apiKey: "sk-ant-test-1234",
      fetchFn: async () => {
        calls += 1;
        return Response.json({});
      },
    });
    expect(calls).toBe(0);
    expect(result).toEqual({
      credentialId: "cred_anth",
      provider: "anthropic",
      status: "unsupported",
    });
  });

  it("fetches live USD remaining balance for OpenRouter", async () => {
    const called: Array<{ url: string; auth: string | null }> = [];
    const result = await fetchCredentialBalance({
      credentialId: "cred_or",
      provider: "openrouter",
      apiKey: "sk-or-v1-secret-91d0",
      fetchFn: async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const headers = new Headers(init?.headers);
        called.push({ url, auth: headers.get("authorization") });
        return Response.json({
          data: { total_credits: 20, total_usage: 7.6 },
        });
      },
    });

    expect(called).toEqual([
      {
        url: "https://openrouter.ai/api/v1/credits",
        auth: "Bearer sk-or-v1-secret-91d0",
      },
    ]);
    expect(result).toEqual({
      credentialId: "cred_or",
      provider: "openrouter",
      status: "available",
      amount: 12.4,
      currency: "USD",
      formatted: "$12.40 left",
    });
  });

  it("fetches live CNY balance for DeepSeek", async () => {
    const calledUrls: string[] = [];
    const result = await fetchCredentialBalance({
      credentialId: "cred_ds",
      provider: "deepseek",
      apiKey: "sk-ds-secret-7c31",
      fetchFn: async (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        calledUrls.push(url);
        return Response.json({
          is_available: true,
          balance_infos: [{ currency: "CNY", total_balance: "86.20" }],
        });
      },
    });

    expect(calledUrls).toEqual(["https://api.deepseek.com/user/balance"]);
    expect(result).toEqual({
      credentialId: "cred_ds",
      provider: "deepseek",
      status: "available",
      amount: 86.2,
      currency: "CNY",
      formatted: "¥86.20 left",
    });
  });

  it("fetches live balance for Kimi respecting intl (USD) and cn (CNY) regions", async () => {
    const calledUrls: string[] = [];
    const fetchFn: typeof globalThis.fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calledUrls.push(url);
      return Response.json({
        code: 0,
        status: true,
        data: { available_balance: url.includes("moonshot.cn") ? 42.5 : 15.25 },
      });
    };

    const intl = await fetchCredentialBalance({
      credentialId: "cred_kimi_intl",
      provider: "kimi",
      region: "intl",
      apiKey: "sk-kimi-intl-1111",
      fetchFn,
    });
    expect(intl).toEqual({
      credentialId: "cred_kimi_intl",
      provider: "kimi",
      status: "available",
      amount: 15.25,
      currency: "USD",
      formatted: "$15.25 left",
    });

    const cn = await fetchCredentialBalance({
      credentialId: "cred_kimi_cn",
      provider: "kimi",
      region: "cn",
      apiKey: "sk-kimi-cn-2222",
      fetchFn,
    });
    expect(cn).toEqual({
      credentialId: "cred_kimi_cn",
      provider: "kimi",
      status: "available",
      amount: 42.5,
      currency: "CNY",
      formatted: "¥42.50 left",
    });
    expect(calledUrls).toEqual([
      "https://api.moonshot.ai/v1/users/me/balance",
      "https://api.moonshot.cn/v1/users/me/balance",
    ]);
  });

  it("returns unavailable cleanly on HTTP errors, malformed payloads, or network failures", async () => {
    const httpErr = await fetchCredentialBalance({
      credentialId: "cred_or_1",
      provider: "openrouter",
      apiKey: "sk-or-bad",
      fetchFn: async () => Response.json({ error: "unauthorized" }, { status: 401 }),
    });
    expect(httpErr).toEqual({
      credentialId: "cred_or_1",
      provider: "openrouter",
      status: "unavailable",
    });

    const badJson = await fetchCredentialBalance({
      credentialId: "cred_ds_1",
      provider: "deepseek",
      apiKey: "sk-ds-bad",
      fetchFn: async () => Response.json({ unexpected: true }),
    });
    expect(badJson).toEqual({
      credentialId: "cred_ds_1",
      provider: "deepseek",
      status: "unavailable",
    });

    const netErr = await fetchCredentialBalance({
      credentialId: "cred_kimi_1",
      provider: "kimi",
      apiKey: "sk-kimi-bad",
      fetchFn: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    expect(netErr).toEqual({
      credentialId: "cred_kimi_1",
      provider: "kimi",
      status: "unavailable",
    });
  });
});

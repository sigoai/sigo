import { describe, expect, test } from "vitest";

import { ModelAccessError } from "./model-access-error.ts";
import { classifyRuntimeCredentialFailure } from "./runtime-credential-status.ts";

describe("classifyRuntimeCredentialFailure (ADR-0070, SIGO-807)", () => {
  test("classifies auth failures across providers as invalid_key", () => {
    expect(
      classifyRuntimeCredentialFailure({
        provider: "anthropic",
        detail:
          '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
      }),
    ).toBe("invalid_key");

    expect(
      classifyRuntimeCredentialFailure({
        provider: "openai",
        error: Object.assign(new Error("Incorrect API key provided"), {
          status: 401,
          code: "invalid_api_key",
        }),
      }),
    ).toBe("invalid_key");

    expect(
      classifyRuntimeCredentialFailure({
        provider: "google",
        detail:
          '400 {"error":{"code":400,"status":"INVALID_ARGUMENT","message":"API key not valid.","details":[{"reason":"API_KEY_INVALID"}]}}',
      }),
    ).toBe("invalid_key");

    expect(
      classifyRuntimeCredentialFailure({
        provider: "kimi",
        error: Object.assign(new Error("Invalid Authentication"), {
          status: 401,
          type: "invalid_authentication_error",
        }),
      }),
    ).toBe("invalid_key");
  });

  test("classifies provider-specific out-of-credit and billing errors as out_of_credit", () => {
    // OpenAI returns 429 with insufficient_quota.
    expect(
      classifyRuntimeCredentialFailure({
        provider: "openai",
        detail:
          '429 {"error":{"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota","code":"insufficient_quota"}}',
      }),
    ).toBe("out_of_credit");

    // Kimi returns 429 with exceeded_current_quota_error.
    expect(
      classifyRuntimeCredentialFailure({
        provider: "kimi",
        detail:
          '429 {"error":{"type":"exceeded_current_quota_error","message":"Your account is suspended due to insufficient balance, please recharge."}}',
      }),
    ).toBe("out_of_credit");

    // Anthropic returns 400 with "credit balance is too low".
    expect(
      classifyRuntimeCredentialFailure({
        provider: "anthropic",
        detail:
          '400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}',
      }),
    ).toBe("out_of_credit");

    // DeepSeek returns 402 Insufficient Balance.
    expect(
      classifyRuntimeCredentialFailure({
        provider: "deepseek",
        error: Object.assign(new Error("Insufficient Balance"), { status: 402 }),
      }),
    ).toBe("out_of_credit");

    // OpenRouter returns 402 requiring more credits.
    expect(
      classifyRuntimeCredentialFailure({
        provider: "openrouter",
        detail:
          '402 {"error":{"code":402,"message":"This request requires more credits, or fewer max_tokens."}}',
      }),
    ).toBe("out_of_credit");

    // Plain message without HTTP status still detects unambiguous billing exhaustion.
    expect(
      classifyRuntimeCredentialFailure({
        provider: "openai",
        detail: "exceeded your current quota (insufficient_quota)",
      }),
    ).toBe("out_of_credit");
  });

  test("ignores rate limits, model errors, transient errors, and local ModelAccessError refusals", () => {
    // Plain 429 rate limit must NOT mark credential out_of_credit.
    expect(
      classifyRuntimeCredentialFailure({
        provider: "openai",
        detail:
          '429 {"error":{"type":"rate_limit_error","message":"Rate limit reached for requests"}}',
      }),
    ).toBeNull();

    // Anthropic 529 overloaded.
    expect(
      classifyRuntimeCredentialFailure({
        provider: "anthropic",
        detail: '529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      }),
    ).toBeNull();

    // 403 model permission error is model_unavailable, not invalid_key.
    expect(
      classifyRuntimeCredentialFailure({
        provider: "openai",
        detail:
          '403 {"error":{"code":"model_not_found","message":"Your project does not have access to the model gpt-5"}}',
      }),
    ).toBeNull();

    // Transient network / 5xx errors leave credential status unchanged.
    expect(
      classifyRuntimeCredentialFailure({
        provider: "anthropic",
        detail: "503 Service Unavailable",
      }),
    ).toBeNull();
    expect(
      classifyRuntimeCredentialFailure({
        provider: "anthropic",
        error: new Error("fetch failed: ECONNRESET"),
      }),
    ).toBeNull();

    // Local refusal from resolveBotModel must not overwrite status.
    expect(
      classifyRuntimeCredentialFailure({
        provider: "anthropic",
        error: new ModelAccessError({
          kind: "billing_disabled",
          code: "out_of_credit",
          message: "Out of credit",
          retryable: true,
        }),
      }),
    ).toBeNull();
  });
});

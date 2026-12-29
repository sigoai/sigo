import { describe, expect, it } from "vitest";

import {
  BYOK_PROVIDER_IDS,
  LISTED_MODEL_PROVIDER_IDS,
  MODEL_PROVIDERS,
  MODEL_PROVIDER_BY_ID,
  detectProviderFromApiKey,
  findCuratedModel,
  getModelProvider,
  getModelProviderLabel,
  getProviderEndpoint,
  getRecommendedModelId,
} from "./contract.ts";

describe("shared model provider registry", () => {
  it("lists all 7 canonical providers with required metadata", () => {
    expect(BYOK_PROVIDER_IDS).toEqual([
      "anthropic",
      "openai",
      "google",
      "openrouter",
      "deepseek",
      "kimi",
      "custom",
    ]);
    expect(LISTED_MODEL_PROVIDER_IDS).toEqual([
      "anthropic",
      "openai",
      "google",
      "openrouter",
      "deepseek",
      "kimi",
    ]);
    expect(MODEL_PROVIDERS.map((provider) => provider.id)).toEqual([...BYOK_PROVIDER_IDS]);

    for (const id of LISTED_MODEL_PROVIDER_IDS) {
      const provider = getModelProvider(id);
      expect(MODEL_PROVIDER_BY_ID[id]).toBe(provider);
      expect(provider.displayName.length).toBeGreaterThan(0);
      expect(provider.endpoints.length).toBeGreaterThanOrEqual(1);
      expect(provider.keyUrl).toMatch(/^https:\/\//);
      expect(provider.usageUrl).toMatch(/^https:\/\//);
      expect(provider.models.length).toBeGreaterThanOrEqual(1);
      expect(provider.models.length).toBeLessThanOrEqual(5);
      const recommended = provider.models.filter((model) => model.recommended);
      expect(recommended).toHaveLength(1);
      expect(recommended[0]?.id).toBe(provider.recommendedModel);
      expect(getRecommendedModelId(id)).toBe(provider.recommendedModel);
      for (const model of provider.models) {
        expect(model.displayName.length).toBeGreaterThan(0);
        expect(model.contextWindow).toBeGreaterThan(0);
      }
    }
  });

  it("says of each listed model whether it sees images", () => {
    const blind = MODEL_PROVIDERS.flatMap((provider) => provider.models)
      .filter((model) => !model.seesImages)
      .map((model) => model.id);
    expect(blind).toEqual([
      "deepseek/deepseek-chat-v3-0324",
      "deepseek-chat",
      "deepseek-reasoner",
      "kimi-k2-turbo-preview",
    ]);
    expect(findCuratedModel("anthropic", "claude-sonnet-4-6")?.seesImages).toBe(true);
  });

  it("maps provider display names, protocols, and balance support accurately", () => {
    expect(getModelProviderLabel("anthropic")).toBe("Anthropic");
    expect(getModelProviderLabel("openai")).toBe("OpenAI");
    expect(getModelProviderLabel("google")).toBe("Google Gemini");
    expect(getModelProviderLabel("openrouter")).toBe("OpenRouter");
    expect(getModelProviderLabel("deepseek")).toBe("DeepSeek");
    expect(getModelProviderLabel("kimi")).toBe("Kimi");
    expect(getModelProviderLabel("custom")).toBe("Custom endpoint");

    expect(getModelProvider("anthropic").protocol).toBe("anthropic-messages");
    expect(getModelProvider("openai").protocol).toBe("openai-completions");
    expect(getModelProvider("google").protocol).toBe("openai-completions");
    expect(getModelProvider("openrouter").protocol).toBe("openai-completions");
    expect(getModelProvider("deepseek").protocol).toBe("openai-completions");
    expect(getModelProvider("kimi").protocol).toBe("openai-completions");
    expect(getModelProvider("custom").protocol).toBe("openai-completions");

    expect(getModelProvider("openrouter").supportsBalance).toBe(true);
    expect(getModelProvider("deepseek").supportsBalance).toBe(true);
    expect(getModelProvider("kimi").supportsBalance).toBe(true);
    expect(getModelProvider("anthropic").supportsBalance).toBe(false);
    expect(getModelProvider("openai").supportsBalance).toBe(false);
    expect(getModelProvider("google").supportsBalance).toBe(false);
    expect(getModelProvider("custom").supportsBalance).toBe(false);
  });

  it("defines both international and China endpoints for Kimi", () => {
    const kimi = getModelProvider("kimi");
    expect(kimi.endpoints).toHaveLength(2);
    expect(getProviderEndpoint("kimi")).toMatchObject({
      region: "intl",
      baseUrl: "https://api.moonshot.ai/v1",
      host: "api.moonshot.ai",
    });
    expect(getProviderEndpoint("kimi", "intl")).toMatchObject({
      region: "intl",
      baseUrl: "https://api.moonshot.ai/v1",
      host: "api.moonshot.ai",
    });
    expect(getProviderEndpoint("kimi", "cn")).toMatchObject({
      region: "cn",
      baseUrl: "https://api.moonshot.cn/v1",
      host: "api.moonshot.cn",
    });
    expect(getProviderEndpoint("custom")).toBeUndefined();
  });

  it("identifies unambiguous provider key prefixes without false positives on generic sk- keys", () => {
    expect(detectProviderFromApiKey("sk-ant-api03-abcdef123456")).toBe("anthropic");
    expect(detectProviderFromApiKey("sk-or-v1-abcdef123456")).toBe("openrouter");
    expect(detectProviderFromApiKey("sk-proj-abcdef123456")).toBe("openai");
    expect(detectProviderFromApiKey("AIzaSyD-abcdef123456")).toBe("google");
    expect(detectProviderFromApiKey("sk-generic-deepseek-or-kimi-key")).toBeUndefined();
    expect(detectProviderFromApiKey("")).toBeUndefined();
  });

  it("looks up curated models by provider and model ID", () => {
    const recommendedId = getRecommendedModelId("anthropic");
    const found = findCuratedModel("anthropic", recommendedId);
    expect(found).toMatchObject({ id: recommendedId, recommended: true });
    expect(findCuratedModel("anthropic", "unknown-model")).toBeUndefined();
    expect(findCuratedModel("custom", "ollama-model")).toBeUndefined();
  });
});

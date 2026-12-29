import { expect, test } from "vitest";

import type { ModelCredentialSummary, ModelSlotTarget } from "../contract.ts";
import { botSeesImages } from "./index.ts";

const key: ModelCredentialSummary = {
  id: "cred_1",
  environmentId: "env_1",
  provider: "deepseek",
  mode: "byok_api",
  keyLast4: "4821",
  status: "ok",
  checkedAt: null,
  createdAt: 1,
  updatedAt: 1,
};

const on = (brain: Partial<ModelSlotTarget>, credential: Partial<ModelCredentialSummary> = {}) =>
  botSeesImages({
    credentials: [{ ...key, ...credential }],
    botModel: {
      botId: "bot_1",
      updatedAt: 1,
      brain: {
        mode: "byok_api",
        provider: "deepseek",
        modelId: "deepseek-chat",
        credentialId: "cred_1",
        ...brain,
      },
    },
  });

test("a listed model sees images as its vendor documents, and one that is not listed does not", () => {
  expect(on({})).toBe(false);
  expect(on({ modelId: "claude-sonnet-4-6" }, { provider: "anthropic" })).toBe(true);
  expect(on({ modelId: "somebody-elses-model" }, { provider: "anthropic" })).toBe(false);
});

test("nothing is said while a client cannot tell", () => {
  expect(botSeesImages(undefined)).toBeUndefined();
  expect(botSeesImages({ credentials: [key] })).toBeUndefined();
  // The key is gone, and the Bot has another problem than its sight.
  expect(on({ credentialId: "cred_2" })).toBeUndefined();
  expect(on({ mode: "custom_https" })).toBeUndefined();
  expect(on({ mode: "subscription_cli", cliKind: "codex" })).toBeUndefined();
});

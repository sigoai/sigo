import { expect, test } from "vitest";

import {
  buildMaskedWebhookUrl,
  buildWebhookHooksOrigin,
  buildWebhookIngressUrl,
  scrubWebhookTokens,
} from "./contract.ts";

test("scrubs accidental webhook URLs and raw tokens pasted into chat", () => {
  const hooksOrigin = buildWebhookHooksOrigin("https://relay.sigo.sh");
  expect(hooksOrigin).toBe("https://hooks.sigo.sh");
  const url = buildWebhookIngressUrl(hooksOrigin, "wh_secretTokenAbcdef1234567890");
  expect(buildMaskedWebhookUrl(hooksOrigin)).toBe("https://hooks.sigo.sh/wh/••••••••");

  const scrubbed = scrubWebhookTokens(
    `Here is my hook ${url} and raw token wh_anotherSecretToken9876543210 please test`,
  );
  expect(scrubbed.redactedCount).toBe(2);
  expect(scrubbed.scrubbedText).not.toContain("wh_secretTokenAbcdef1234567890");
  expect(scrubbed.scrubbedText).not.toContain("wh_anotherSecretToken9876543210");
  expect(scrubbed.scrubbedText).toContain("[redacted webhook URL]");
  expect(scrubbed.scrubbedText).toContain("[redacted webhook token]");
});

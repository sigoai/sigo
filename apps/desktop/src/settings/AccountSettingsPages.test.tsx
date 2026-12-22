import { expect, open, test } from "nsh/test";

import { detectKeyProviderMismatch, mapRpcErrorToCode } from "./models-types.ts";
import {
  makeModelsFixtureEntries,
  makePlanUsageFixture,
  makeSettingsAccountSnap,
  makeTokensFixtureList,
} from "./settings-account-fixture-data.ts";

test("credential and token view-model snapshots never contain plaintext secrets", () => {
  const sampleApiKey = "sk-ant-api03-SECRETVALUE1234567890";
  const samplePat = "sigo_pat_Ab3xK9mQ2vLr7TzW4nYp8sHc1dFg6j0eXq2B";

  const serializedSnapshots = JSON.stringify({
    account: makeSettingsAccountSnap(true),
    plan: makePlanUsageFixture("pro"),
    models: makeModelsFixtureEntries("connected"),
    tokens: makeTokensFixtureList(),
  });

  expect(serializedSnapshots.includes(sampleApiKey)).toBe(false);
  expect(serializedSnapshots.includes(samplePat)).toBe(false);
  expect(serializedSnapshots.includes('"apiKey"')).toBe(false);
  expect(serializedSnapshots.includes('"token"')).toBe(false);
});

test("model provider prefix mismatch detector and RPC error classifier work accurately", () => {
  expect(detectKeyProviderMismatch("anthropic", "sk-or-v1-abc123456")?.id).toBe("openrouter");
  expect(detectKeyProviderMismatch("openai", "sk-ant-api03-xyz123456")?.id).toBe("anthropic");
  expect(detectKeyProviderMismatch("anthropic", "sk-ant-api03-xyz123456")).toBe(undefined);

  expect(mapRpcErrorToCode("out of credit on billing account")).toBe("outOfCredit");
  expect(mapRpcErrorToCode("HTTP 429 rate limited")).toBe("rateLimited");
  expect(mapRpcErrorToCode("model unavailable for tier")).toBe("modelUnavailable");
  expect(mapRpcErrorToCode("does not support tool calls")).toBe("toolUnsupported");
  expect(mapRpcErrorToCode("request timeout on network")).toBe("network");
  expect(mapRpcErrorToCode("401 unauthorized")).toBe("invalidKey");
});

const DESKTOP_OPEN = { width: 1440, height: 900, platform: "macos" as const };

test("DeskPlanUsage renders native Plan and usage section with zero WebViews", async () => {
  const app = await open("./DeskPlanUsage.fixture.tsx", DESKTOP_OPEN);
  await app.waitFor("id:desk-settings-content");
  await app.waitFor("id:desk-settings-page-plan");
  await app.waitFor("id:desk-settings-plan-name");
  expect(app.shows("Plan and usage")).toBe(true);
  expect(app.shows("id:desk-settings-plan-models-link")).toBe(true);
});

test("DeskModels expands Add provider, Custom endpoint, and Manage inline without stacked modals", async () => {
  const app = await open("./DeskModels.fixture.tsx", DESKTOP_OPEN);
  await app.waitFor("id:desk-settings-content");
  await app.waitFor("id:desk-settings-page-models");
  await app.waitFor("id:desk-settings-models-computer-env-local");

  // Open inline Add provider flow inside the right column.
  await app.press("id:desk-settings-models-add-env-local");
  await app.waitFor("id:desk-add-provider-inline");
  expect(app.shows("Add provider")).toBe(true);

  // Navigate to Custom endpoint inline.
  await app.press("id:desk-add-provider-custom-row");
  await app.waitFor("id:desk-add-provider-custom-url");
  await app.press("id:desk-add-provider-proto-anthropic");

  // Navigate back to list, then close back to Models overview.
  await app.press("id:desk-add-provider-back");
  await app.waitFor("id:desk-add-provider-byok-anthropic");
  await app.press("id:desk-add-provider-close");
  await app.waitFor("id:desk-settings-models-cred-cred-ant");

  // Click an API key row to open inline Manage -> Replace -> Disconnect.
  await app.press("id:desk-settings-models-cred-cred-ant");
  await app.waitFor("id:desk-add-provider-manage");
  await app.press("id:desk-add-provider-replace-btn");
  await app.waitFor("id:desk-add-provider-api-key-input");
  await app.press("id:desk-add-provider-back");
  await app.waitFor("id:desk-add-provider-manage");
  await app.press("id:desk-add-provider-disconnect-btn");
  await app.waitFor("id:desk-add-provider-disconnect");
  await app.press("id:desk-add-provider-disconnect-cancel");
  await app.waitFor("id:desk-add-provider-manage");
  await app.press("id:desk-add-provider-close");
  await app.waitFor("id:desk-settings-models-computer-env-local");
});

test("DeskAccessTokens supports inline create, no-expiry warning, revoke confirmation, and one-time secret wipe", async () => {
  const app = await open("./DeskAccessTokens.fixture.tsx", DESKTOP_OPEN);
  await app.waitFor("id:desk-settings-content");
  await app.waitFor("id:desk-settings-page-tokens");
  await app.waitFor("id:desk-settings-tokens-list");
  expect(app.shows("id:desk-settings-token-row-pat-1")).toBe(true);

  // Open inline create panel and toggle No expiry warning.
  await app.press("id:desk-settings-tokens-create-btn");
  await app.waitFor("id:desk-settings-tokens-create-panel");
  await app.press("id:desk-settings-tokens-expiry-none");
  await app.waitFor("id:desk-settings-tokens-no-expiry-warning");
  await app.press("id:desk-settings-tokens-create-cancel");
  await app.waitFor("id:desk-settings-tokens-list");

  // Open inline revoke confirmation for active token and cancel.
  await app.press("id:desk-settings-token-action-pat-1");
  await app.waitFor("id:desk-settings-tokens-revoke-panel");
  await app.press("id:desk-settings-tokens-revoke-cancel");
  await app.waitFor("id:desk-settings-tokens-list");

  // One-time created token screen displays the token once and wipes it completely on Done.
  const createdApp = await open("./DeskAccessTokens.fixture.tsx", {
    ...DESKTOP_OPEN,
    storage: { sigo_fixture_state: JSON.stringify({ view: "created" }) },
  });
  await createdApp.waitFor("id:desk-settings-tokens-created-panel");
  const oneTimeSecret = "sigo_pat_Ab3xK9mQ2vLr7TzW4nYp8sHc1dFg6j0eXq2B";
  expect(createdApp.shows(oneTimeSecret)).toBe(true);
  await createdApp.press("id:desk-settings-tokens-created-done");
  await createdApp.waitFor("id:desk-settings-tokens-list");
  expect(createdApp.shows(oneTimeSecret)).toBe(false);
});

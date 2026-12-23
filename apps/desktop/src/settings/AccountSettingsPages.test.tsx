import { expect, open, test } from "nsh/test";

import { replacementModels } from "./model-usage.ts";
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

test("Plan shows what the account has and what is left", async () => {
  const app = await open("./DeskPlanUsage.fixture.tsx", {
    ...DESKTOP_OPEN,
    storage: { sigo_fixture_state: JSON.stringify({ plan: "pro" }) },
  });
  await app.waitFor("id:desk-settings-page-plan");
  expect(app.shows("Manage billing")).toBe(true);
  expect(app.shows("Cloud computer today")).toBe(true);
  expect(app.shows("id:desk-settings-back")).toBe(true);
});

test("Models opens Add provider as a page, and every step goes back", async () => {
  const app = await open("./DeskModels.fixture.tsx", DESKTOP_OPEN);
  await app.waitFor("id:desk-settings-content");
  await app.waitFor("id:desk-settings-page-models");
  await app.waitFor("id:desk-settings-models-computer-env-local");

  await app.press("id:desk-settings-models-add");
  await app.waitFor("id:desk-add-provider-inline");
  await app.press("id:desk-add-provider-custom-row");
  await app.waitFor("id:desk-add-provider-custom-url");
  // Nothing to connect until a model is found on the server.
  expect(app.shows("Find models")).toBe(true);
  await app.press("id:desk-settings-back");
  await app.waitFor("id:desk-add-provider-byok-openai");

  // A provider that is already connected opens its key instead of asking for a second one.
  await app.press("id:desk-add-provider-byok-anthropic");
  await app.waitFor("id:desk-add-provider-manage");
  await app.press("id:desk-add-provider-replace-btn");
  await app.waitFor("id:desk-add-provider-api-key-input");
  await app.press("id:desk-settings-back");
  await app.waitFor("id:desk-add-provider-manage");
  await app.press("id:desk-settings-back");
  await app.waitFor("id:desk-add-provider-custom-row");
  await app.press("id:desk-settings-back");
  await app.waitFor("id:desk-settings-models-cred-cred-ant");
});

test("Disconnecting a key moves its Bots to a model that works", async () => {
  const app = await open("./DeskModels.fixture.tsx", DESKTOP_OPEN);
  await app.press("id:desk-settings-models-cred-cred-ant");
  await app.waitFor("id:desk-add-provider-manage");
  await app.press("id:desk-add-provider-disconnect-btn");
  await app.waitFor("id:desk-add-provider-disconnect");
  await app.press("id:desk-add-provider-replacement");
  expect(app.menu()?.map((item) => item.label)).toEqual(["Codex", "OpenRouter"]);
  await app.chooseMenuItem("OpenRouter");
  await app.waitFor("OpenRouter");
  await app.press("id:desk-add-provider-disconnect-cancel");
  await app.waitFor("id:desk-add-provider-manage");

  const entry = makeModelsFixtureEntries("connected")[0];
  const leaving = entry?.overview?.credentials[0];
  if (!leaving) throw new Error("The connected fixture has a key");
  expect(replacementModels(entry.overview, leaving)[0]?.target).toEqual({
    mode: "subscription_cli",
    provider: "codex-app-server",
    modelId: "default",
    credentialId: "",
    cliKind: "codex",
    effort: "",
  });
});

test("a broken key says who it stops and keeps its one fix apart from the row", async () => {
  const app = await open("./DeskModels.fixture.tsx", {
    ...DESKTOP_OPEN,
    storage: { sigo_fixture_state: JSON.stringify({ view: "attention" }) },
  });
  await app.waitFor("id:desk-settings-models-replace-cred-ant");
  expect(app.shows("Key rejected. Iris can't answer")).toBe(true);
  await app.press("id:desk-settings-models-replace-cred-ant");
  await app.waitFor("id:desk-add-provider-api-key-input");
  expect(app.shows("id:desk-add-provider-manage")).toBe(false);
});

test("a key for another provider is offered there instead", async () => {
  const app = await open("./DeskAddProvider.fixture.tsx", {
    ...DESKTOP_OPEN,
    storage: { sigo_fixture_state: JSON.stringify({ step: "wrongProvider" }) },
  });
  await app.waitFor("id:desk-add-provider-switch-provider");
  await app.press("id:desk-add-provider-switch-provider");
  await app.waitUntil(() => !app.shows("id:desk-add-provider-switch-provider"));
  expect(app.shows("OpenRouter")).toBe(true);
});

test("a rejected key cannot be sent again until it changes", async () => {
  const app = await open("./DeskAddProvider.fixture.tsx", {
    ...DESKTOP_OPEN,
    storage: { sigo_fixture_state: JSON.stringify({ step: "failed", error: "invalidKey" }) },
  });
  await app.waitFor("Open Anthropic Console");
  expect(app.enabled("id:desk-add-provider-submit")).toBe(false);
  await app.type("id:desk-add-provider-api-key-input", "1");
  await app.waitUntil(() => app.enabled("id:desk-add-provider-submit"));
  expect(app.shows("Open Anthropic Console")).toBe(false);

  const busy = await open("./DeskAddProvider.fixture.tsx", {
    ...DESKTOP_OPEN,
    storage: { sigo_fixture_state: JSON.stringify({ step: "failed", error: "network" }) },
  });
  await busy.waitFor("Try again");
  expect(busy.enabled("id:desk-add-provider-submit")).toBe(true);
});

test("tokens are created and revoked in dialogs, and a new one is wiped after it is shown once", async () => {
  const app = await open("./DeskAccessTokens.fixture.tsx", DESKTOP_OPEN);
  await app.waitFor("id:desk-settings-content");
  await app.waitFor("id:desk-settings-page-tokens");
  await app.waitFor("id:desk-settings-tokens-list");
  expect(app.shows("id:desk-settings-token-row-pat-1")).toBe(true);

  await app.press("id:desk-settings-tokens-create-btn");
  await app.waitFor("id:desk-settings-tokens-create-panel");
  await app.press("id:desk-settings-tokens-expiry");
  await app.chooseMenuItem("Never");
  await app.waitFor("id:desk-settings-tokens-no-expiry-warning");
  await app.press("id:desk-settings-tokens-create-cancel");
  await app.waitUntil(() => !app.shows("id:desk-settings-tokens-create-panel"));

  await app.press("id:desk-settings-token-action-pat-1");
  await app.chooseMenuItem("Revoke…");
  await app.waitFor("id:desk-settings-tokens-revoke-panel");
  await app.press("id:desk-settings-tokens-revoke-cancel");
  await app.waitUntil(() => !app.shows("id:desk-settings-tokens-revoke-panel"));

  const createdApp = await open("./DeskAccessTokens.fixture.tsx", {
    ...DESKTOP_OPEN,
    storage: { sigo_fixture_state: JSON.stringify({ view: "created" }) },
  });
  await createdApp.waitFor("id:desk-settings-tokens-created-panel");
  const oneTimeSecret = "sigo_pat_Ab3xK9mQ2vLr7TzW4nYp8sHc1dFg6j0eXq2B";
  expect(createdApp.shows(oneTimeSecret)).toBe(true);
  // One press takes it and goes on; Escape does not lose it.
  await createdApp.keyboard.press("Escape");
  expect(createdApp.shows(oneTimeSecret)).toBe(true);
  await createdApp.press("id:desk-settings-tokens-created-copy");
  await createdApp.waitUntil(() => !createdApp.shows("id:desk-settings-tokens-created-panel"));
  expect(createdApp.clipboard()).toBe(oneTimeSecret);
  expect(createdApp.shows(oneTimeSecret)).toBe(false);
});

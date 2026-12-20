import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { startFakeModelProvider, type FakeModelProvider } from "./fake-model-provider.ts";

// SIGO-806: Custom endpoint connect flow (DeskAddProvider step=custom, ADR-0070, Decision 0132).
// Exercises live /models discovery, tool-call probe rejection (tool_unsupported), SSRF/HTTPS guard,
// multi-endpoint saving (OpenAI-compatible keyless + Anthropic-compatible with key), and a real
// Bot answering via the connected custom endpoint models on an isolated herdr-core.

function createLoopbackTlsCert(dir: string): {
  readonly key: string;
  readonly cert: string;
  readonly certPath: string;
} {
  const keyPath = join(dir, "loopback-key.pem");
  const certPath = join(dir, "loopback-cert.pem");
  execFileSync("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-keyout",
    keyPath,
    "-out",
    certPath,
    "-days",
    "1",
    "-nodes",
    "-subj",
    "/CN=127.0.0.1",
    "-addext",
    "subjectAltName=IP:127.0.0.1,DNS:localhost",
  ]);
  return {
    key: readFileSync(keyPath, "utf8"),
    cert: readFileSync(certPath, "utf8"),
    certPath,
  };
}

const overviewCredentialsSchema = z.object({
  credentials: z.array(
    z.object({
      id: z.string(),
      provider: z.string(),
      baseUrl: z.string().optional(),
      protocol: z.string().optional(),
      status: z.string(),
    }),
  ),
});

test.describe("Custom endpoint flow (SIGO-806)", () => {
  test.setTimeout(90_000);

  test("discovers models, rejects tool_unsupported and plain HTTP, saves OpenAI & Anthropic custom endpoints, and Bot answers", async ({
    browser,
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-custom-endpoint-e2e-");
    const tls = createLoopbackTlsCert(root);
    const core = await startCore(join(root, "core"), "custom-endpoint-e2e");
    const anthropicKey = "sk-custom-anth-playwright-7788";

    let fakeOpenAi: FakeModelProvider | undefined;
    let fakeAnthropic: FakeModelProvider | undefined;
    let localEnv: BrowserBotEnvironment | undefined;

    try {
      fakeOpenAi = await startFakeModelProvider({
        validApiKeys: [],
        models: ["qwen2.5-coder:32b", "llama3.3:70b"],
        replyText: ({ model }) => `Custom OpenAI reply from ${model}`,
        tls: { key: tls.key, cert: tls.cert },
      });
      fakeAnthropic = await startFakeModelProvider({
        validApiKeys: [anthropicKey],
        models: ["claude-gw-sonnet", "claude-gw-haiku"],
        replyText: ({ model }) => `Custom Anthropic reply from ${model}`,
        tls: { key: tls.key, cert: tls.cert },
      });

      localEnv = await startBrowserBotEnvironment({
        browser,
        root,
        coreSocket: core.socketPath,
        env: {
          NODE_EXTRA_CA_CERTS: tls.certPath,
          SIGO_TEST_MODE: "1",
          SIGO_CUSTOM_ENDPOINT_ALLOW_LOOPBACK: "1",
        },
      });

      await page.emulateMedia({ colorScheme: "dark" });
      await localEnv.signIn(page);
      const owner = await localEnv.owner();
      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });

      // 1. Create a Bot and open Bot settings -> Add provider -> Custom endpoint.
      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      await sidebar.locator('[data-slot="bots-empty-new"]').click();
      const newBotDialog = page.locator('[data-slot="new-bot-dialog"]');
      await expect(newBotDialog).toBeVisible();
      await newBotDialog.getByLabel("Name").fill("Nova");
      await newBotDialog.getByRole("button", { name: /^Create/ }).click();
      await expect(newBotDialog).toBeHidden();

      await page.locator('[data-slot="bot-header-capsule"]').click();
      const homePanel = page.locator('[data-slot="bot-home-panel"]');
      await homePanel.getByRole("button", { name: "Bot settings" }).click();
      const section = homePanel.locator('[data-slot="bot-model-settings"]');
      await expect(section).toBeVisible();

      // Open Add provider dialog and click Custom endpoint.
      // Add provider… ends the Provider menu (decision 0137).
      await section.locator('[data-slot="bot-model-provider"]').click();
      await page.locator('[data-slot="add-provider-row-button"]').click();
      const addDialog = page.locator('[data-slot="add-provider-dialog"]');
      await expect(addDialog).toBeVisible();
      await addDialog.locator('[data-slot="add-provider-row"][data-provider-id="custom"]').click();
      await expect(addDialog.getByRole("heading", { name: "Custom endpoint" })).toBeVisible();

      // 2. Plain HTTP URL is rejected by the SSRF/HTTPS guard (even when loopback is allowed for tests).
      await addDialog.getByLabel("Base URL").fill("http://127.0.0.1:11434/v1");
      await addDialog.getByLabel("Model ID").fill("qwen2.5-coder:32b");
      await addDialog.locator('[data-slot="add-provider-submit"]').click();
      const errAlert = addDialog.locator('[data-slot="add-provider-error"]');
      await expect(errAlert).toBeVisible({ timeout: 10_000 });
      await expect(errAlert).toContainText("Custom endpoints must use HTTPS.");

      // 3. Fill HTTPS OpenAI-compatible custom endpoint (keyless) -> live /models discovery -> pick model.
      const openAiUrl = `${fakeOpenAi.baseUrl}/v1`;
      const urlInput = addDialog.getByLabel("Base URL");
      await urlInput.fill(openAiUrl);
      await urlInput.blur();

      const modelsList = addDialog.locator('[data-slot="custom-endpoint-models"]');
      await expect(modelsList).toBeVisible({ timeout: 15_000 });
      await expect(addDialog).toContainText("· 2 found");
      await modelsList.getByRole("option", { name: "llama3.3:70b" }).click();

      // 4. Rejects tool_unsupported before saving.
      fakeOpenAi.setFailureMode("tool_unsupported");
      await addDialog.locator('[data-slot="add-provider-submit"]').click();
      await expect(errAlert).toBeVisible({ timeout: 15_000 });
      await expect(errAlert).toContainText("llama3.3:70b answered without calling tools.");
      const overviewAfterToolFail = overviewCredentialsSchema.parse(
        await (await owner("/api/models/overview", {})).json(),
      );
      expect(overviewAfterToolFail.credentials).toHaveLength(0);

      // 5. Enable tool calling -> verifies, connects keyless OpenAI custom endpoint, switches Nova.
      fakeOpenAi.setFailureMode("none");
      await addDialog.locator('[data-slot="add-provider-submit"]').click();
      const openAiHost = new URL(openAiUrl).host;
      await expect(addDialog.getByRole("heading", { name: `${openAiHost} connected` })).toBeVisible(
        { timeout: 15_000 },
      );
      await addDialog.locator('[data-slot="add-provider-done"]').click();
      await expect(addDialog).toBeHidden();

      // 6. Send a real message to Nova -> answers via the OpenAI-compatible custom endpoint model.
      await page.locator('[data-slot="bot-header-capsule"]').click();
      const composer = page.getByLabel("Message Nova");
      await expect(composer).toBeVisible();
      await composer.fill("Ping custom OpenAI");
      await composer.press("Enter");
      await expect(page.getByText("Custom OpenAI reply from llama3.3:70b")).toBeVisible({
        timeout: 30_000,
      });

      // 7. Connect a SECOND custom endpoint on the same computer speaking Anthropic API (with key).
      await page.locator('[data-slot="bot-header-capsule"]').click();
      await homePanel.getByRole("button", { name: "Bot settings" }).click();
      // Add provider… ends the Provider menu (decision 0137).
      await section.locator('[data-slot="bot-model-provider"]').click();
      await page.locator('[data-slot="add-provider-row-button"]').click();
      await expect(addDialog).toBeVisible();
      await addDialog.locator('[data-slot="add-provider-row"][data-provider-id="custom"]').click();

      const anthropicUrl = `${fakeAnthropic.baseUrl}/v1`;
      await addDialog.getByLabel("Base URL").fill(anthropicUrl);
      await addDialog.getByLabel("API key").fill(anthropicKey);
      await addDialog.getByRole("radio", { name: "Anthropic API" }).click();

      await expect(modelsList).toBeVisible({ timeout: 15_000 });
      await expect(modelsList.getByRole("option", { name: "claude-gw-sonnet" })).toBeVisible();
      await addDialog.locator('[data-slot="add-provider-submit"]').click();
      const anthropicHost = new URL(anthropicUrl).host;
      await expect(
        addDialog.getByRole("heading", { name: `${anthropicHost} connected` }),
      ).toBeVisible({ timeout: 15_000 });
      await addDialog.locator('[data-slot="add-provider-done"]').click();
      await expect(addDialog).toBeHidden();

      // Verify BOTH custom endpoints are persisted on the same computer with host display names.
      const overviewText = await (await owner("/api/models/overview", {})).text();
      expect(overviewText).not.toContain(anthropicKey);
      const overviewAfterBoth = overviewCredentialsSchema.parse(JSON.parse(overviewText));
      expect(overviewAfterBoth.credentials).toHaveLength(2);
      expect(
        overviewAfterBoth.credentials
          .map((c) => c.protocol ?? "")
          .sort((a, b) => a.localeCompare(b)),
      ).toEqual(["anthropic-messages", "openai-completions"]);

      // 8. Send another real message -> Nova answers via the Anthropic-compatible custom endpoint!
      await page.locator('[data-slot="bot-header-capsule"]').click();
      await composer.fill("Ping custom Anthropic");
      await composer.press("Enter");
      await expect(page.getByText("Custom Anthropic reply from claude-gw-sonnet")).toBeVisible({
        timeout: 30_000,
      });
    } finally {
      await localEnv?.dispose();
      await fakeOpenAi?.close();
      await fakeAnthropic?.close();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { BOT_CONVERSATION_PROTOCOL_VERSION } from "../../contexts/bots/src/contract.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startFakeModelProvider, type FakeModelProvider } from "./fake-model-provider.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";

// SIGO-374 / SIGO-637 / SIGO-804: the Bot settings `Model` section (ADR-0057, ADR-0070, decisions
// 0122 and 0137). Provider, Model and Thinking value rows: the Provider menu lists coding plans and
// connected API keys with their Model readiness, the Provider row shows the chosen one's readiness
// and fix, discovery refreshes on its own when the window regains focus, a used-up limit reads
// `Limit reached` with its reset time, `Add provider` verifies keys before saving, and switching
// models in the Model menu immediately changes the model used on the Bot's next reply. SIGO-639:
// `Sign in` opens a terminal running the agent's own login command, and readiness turns `Ready` on
// its own when that terminal exits.

/** Records the page as a DeskBotChat settings state for `pnpm design:conformance` (no-op without SIGO_DESIGN_SHOTS). */
const designShot = (page: Page, model: string) =>
  recordDesignShot(page.locator('[data-slot="bot-home-panel"]'), {
    board: "DeskBotChat",
    state: { platform: "desktop", panel: "settings", env: "online", model },
    theme: "dark",
  });

const RETIRED_COPY = [
  "Brain model slot",
  "BYOK",
  "Subscription CLI",
  "Hosted",
  "Scan CLIs",
  "Verify & save",
  "Add custom endpoint",
];

test.describe("Bot model settings and Model readiness (SIGO-374, SIGO-637, SIGO-804, SIGO-810)", () => {
  test.setTimeout(120_000);

  test("readiness follows an external install, a used-up limit, and saved API keys", async ({
    browser,
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-model-e2e-");
    const fakeBin = join(root, "fake-bin");
    mkdirSync(fakeBin, { recursive: true });
    // Host daemon's HOME is `root`; each login shell puts `fakeBin` on PATH. Codex is installed
    // into it later, while the Bot settings are open, to stand in for an external install.
    for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
      writeFileSync(join(root, profile), `export PATH="${fakeBin}:$PATH"\n`);
    }

    const validAnthropicKey = "sk-ant-playwright-secret-99887766";
    const replacementAnthropicKey = "sk-ant-playwright-rotated-55443322";
    const badAnthropicKey = "sk-ant-playwright-wrong-0000";
    const core = await startCore(join(root, "core"), "model-e2e");
    let fakeAnthropic: FakeModelProvider | undefined;
    let localEnv: BrowserBotEnvironment | undefined;

    try {
      fakeAnthropic = await startFakeModelProvider({
        validApiKeys: [validAnthropicKey],
        replyText: ({ model }) => `Anthropic verified reply from ${model}`,
      });
      localEnv = await startBrowserBotEnvironment({
        browser,
        root,
        coreSocket: core.socketPath,
        env: {
          SIGO_TEST_MODE: "1",
          SIGO_MODEL_PROVIDER_BASE_URLS: JSON.stringify({ anthropic: fakeAnthropic.baseUrl }),
        },
      });
      await page.emulateMedia({ colorScheme: "dark" });
      await localEnv.signIn(page);
      const owner = await localEnv.owner();
      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });

      // 1. Open DeskBotNew, verify the legacy Agent selector row is absent while the Bot model line shows No model ready, then create a Bot and open Bot settings.
      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      await sidebar.locator('[data-slot="bots-empty-new"]').click();
      const dialog = page.locator('[data-slot="new-bot-dialog"]');
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('[data-slot="bot-agent-selector"]')).toHaveCount(0);
      await expect(dialog.locator('[data-slot="new-bot-model"]')).toContainText("No model ready");
      await dialog.getByLabel("Name").fill("Nova");
      await dialog.getByRole("button", { name: /^Create/ }).click();
      await expect(dialog).toBeHidden();

      await page.locator('[data-slot="bot-header-capsule"]').click();
      const homePanel = page.locator('[data-slot="bot-home-panel"]');
      await homePanel.getByRole("button", { name: "Bot settings" }).click();
      const section = homePanel.locator('[data-slot="bot-model-settings"]');
      await expect(section).toBeVisible();

      // 2. Provider, Model and Thinking rows (decision 0137): no coding plan is installed -> `noModel`
      // guidance, Model and Thinking wait for a ready provider, and Codex reads `Not found` in the Provider menu.
      await expect(section.locator('[data-slot="bot-model-type"]')).toHaveCount(0);
      const providerMenu = section.locator('[data-slot="bot-model-provider"]');
      const providerLine = section.locator(
        '[data-slot="bot-model-provider-row"] [data-slot="model-readiness"]',
      );
      await expect(section).toContainText(
        "Nothing on this computer can answer yet. Choose a provider: sign in to a coding plan or add an API key.",
      );
      await expect(providerMenu).toHaveAccessibleName("Provider: Choose…");
      await expect(section.getByRole("button", { name: "Model: —" })).toBeDisabled();
      await expect(section.getByRole("button", { name: "Thinking: —" })).toBeDisabled();
      await expect(section.locator('[data-slot="bot-model-footnote"]')).toHaveText(
        "Routines use the same model.",
      );
      for (const retired of RETIRED_COPY) {
        await expect(homePanel).not.toContainText(retired);
      }
      await designShot(page, "noModel");
      await providerMenu.click();
      const codexOption = page.locator(
        '[data-slot="bot-model-provider-option"][data-coding-plan="codex"]',
      );
      await expect(codexOption.locator('[data-slot="model-readiness"]')).toHaveText(
        "Not found on this computer",
      );

      // 3. Codex can be chosen before it is installed: the Provider row then offers its install guide.
      await codexOption.click();
      await expect(providerMenu).toHaveAccessibleName("Provider: Codex");
      await expect(providerLine).toHaveText("Not found on this computer");
      await expect(section.getByRole("link", { name: "Install guide" })).toBeVisible();

      // 4. Install Codex outside Sigo, then return to the window: discovery refreshes on focus and
      // Codex runs its own model and thinking level (Default) until the owner picks others.
      const codexShim = join(fakeBin, "codex");
      writeFileSync(codexShim, "#!/bin/sh\necho 'codex 0.99.0'\n", { mode: 0o755 });
      chmodSync(codexShim, 0o755);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(providerLine).toHaveAttribute("data-state", "ready", { timeout: 20_000 });
      await expect(providerLine).toHaveText("Coding plan · Ready");
      await expect(section).not.toContainText("Nothing on this computer can answer yet");
      await expect(section.getByRole("button", { name: "Model: Default" })).toBeVisible();
      await expect(section.getByRole("button", { name: /^Thinking: / })).toBeVisible();
      await designShot(page, "ready");

      // 5. Codex reports its limit used up: readiness is pushed as `Limit reached` with the reset.
      const reportRes = await owner("/api/models/quota/report", {
        subscriptionKey: "cli:codex",
        resetsAt: Date.now() + 30 * 60_000,
        reason: "5-hour usage limit reached",
      });
      expect(reportRes.status).toBe(200);
      await expect(providerLine).toContainText(/^Limit reached · resets \d{1,2}:\d{2}/);
      await designShot(page, "limitReached");
      expect(
        (await owner("/api/models/quota/clear", { subscriptionKey: "cli:codex" })).status,
      ).toBe(200);
      await expect(providerLine).toHaveAttribute("data-state", "ready");

      // 6. Add provider… at the end of the Provider menu verifies API keys against Anthropic before
      // saving; wrong key fails without saving, valid key connects and switches Nova to the
      // recommended model, and switching models in the Model menu changes Nova's next reply.
      await providerMenu.click();
      await page.locator('[data-slot="add-provider-row-button"]').click();
      const addDialog = page.locator('[data-slot="add-provider-dialog"]');
      await expect(addDialog).toBeVisible();
      await addDialog
        .locator('[data-slot="add-provider-row"][data-provider-id="anthropic"]')
        .click();
      await expect(addDialog.getByRole("heading", { name: "Connect Anthropic" })).toBeVisible();

      // 6a. Paste a wrong key -> single-line error, raw body & key never leaked, nothing saved.
      await addDialog.getByLabel("API key").fill(badAnthropicKey);
      await addDialog.locator('[data-slot="add-provider-submit"]').click();
      const addError = addDialog.locator('[data-slot="add-provider-error"]');
      await expect(addError).toBeVisible({ timeout: 15_000 });
      await expect(addError).toContainText("Anthropic didn't accept this key.");
      await expect(addError).not.toContainText(badAnthropicKey);
      await expect(addError).not.toContainText("fake provider");
      const overviewAfterFail = z
        .object({ credentials: z.array(z.unknown()) })
        .parse(await (await owner("/api/models/overview", {})).json());
      expect(overviewAfterFail.credentials).toHaveLength(0);

      // 6b. Paste a valid key -> verifies, connects, switches Nova to recommended model.
      await addDialog.getByLabel("API key").fill(validAnthropicKey);
      await addDialog.locator('[data-slot="add-provider-submit"]').click();
      await expect(addDialog.getByRole("heading", { name: "Anthropic connected" })).toBeVisible({
        timeout: 15_000,
      });
      await expect(addDialog).toContainText(
        "The key works on this computer. Nova now thinks with Claude Sonnet 4.6.",
      );
      await addDialog.locator('[data-slot="add-provider-done"]').click();
      await expect(addDialog).toBeHidden();

      await expect(providerMenu).toHaveAccessibleName("Provider: Anthropic");
      await expect(providerLine).toHaveText("API key ••••7766 · Ready");
      await expect(section).not.toContainText(validAnthropicKey);
      const modelPicker = section.locator('[data-slot="bot-model-picker"]');
      await expect(modelPicker).toBeVisible();
      await expect(modelPicker).toContainText("Claude Sonnet 4.6");
      // API keys run without a thinking level on the Bot brain path.
      await expect(section.getByRole("button", { name: "Thinking: —" })).toBeDisabled();
      await designShot(page, "keyReady");

      const overviewText = await (await owner("/api/models/overview", {})).text();
      expect(overviewText).toContain('"provider":"anthropic"');
      expect(overviewText).toContain('"keyLast4":"7766"');
      expect(overviewText).not.toContain(validAnthropicKey);
      const parsedOverview = z
        .object({ credentials: z.array(z.record(z.string(), z.unknown())) })
        .parse(JSON.parse(overviewText));
      expect(parsedOverview.credentials[0]).not.toHaveProperty("modelId");
      expect(parsedOverview.credentials[0]).not.toHaveProperty("label");
      expect(parsedOverview.credentials[0]).not.toHaveProperty("verifiedAt");
      expect(parsedOverview.credentials[0]).not.toHaveProperty("keyHint");

      // 6c. Send a real message to Nova and verify it answers via the recommended Anthropic model.
      await page.locator('[data-slot="bot-header-capsule"]').click();
      const composer = page.getByLabel("Message Nova");
      await expect(composer).toBeVisible();
      await composer.fill("Ping Anthropic");
      await composer.press("Enter");
      await expect(page.getByText("Anthropic verified reply from claude-sonnet-4-6")).toBeVisible({
        timeout: 20_000,
      });
      expect(
        fakeAnthropic.requests.some((req) => !req.isProbe && req.model === "claude-sonnet-4-6"),
      ).toBe(true);

      // 6d. Switch models via the Model menu and verify Nova's very next reply uses the new model.
      await page.locator('[data-slot="bot-header-capsule"]').click();
      await homePanel.getByRole("button", { name: "Bot settings" }).click();
      await expect(modelPicker).toBeVisible();
      await modelPicker.click();
      await expect(
        page.locator('[data-slot="bot-model-picker-option"][data-value="claude-sonnet-4-6"]'),
      ).toContainText("Recommended");
      await page
        .locator('[data-slot="bot-model-picker-option"][data-value="claude-opus-4-6"]')
        .click();
      await expect(modelPicker).toContainText("Claude Opus 4.6");

      await page.locator('[data-slot="bot-header-capsule"]').click();
      await composer.fill("Ping Opus");
      await composer.press("Enter");
      await expect(page.getByText("Anthropic verified reply from claude-opus-4-6")).toBeVisible({
        timeout: 20_000,
      });
      expect(
        fakeAnthropic.requests.some((req) => !req.isProbe && req.model === "claude-opus-4-6"),
      ).toBe(true);

      // 6e. Runtime key revocation -> 401 marks Key rejected -> repair card Replace key -> recovers & answers.
      fakeAnthropic.setValidApiKeys([replacementAnthropicKey]);
      await composer.fill("Ping after revocation");
      await composer.press("Enter");

      const headerStatus = page.locator('[data-slot="bot-header-readiness"]');
      await expect(headerStatus).toHaveText("Key rejected", { timeout: 20_000 });
      const fixCard = page.locator('[data-slot="bot-model-fix-card"]');
      await expect(fixCard).toBeVisible();
      await expect(fixCard).toContainText("Anthropic rejected Nova's API key");

      await fixCard.getByRole("button", { name: "Replace key" }).click();
      await expect(addDialog).toBeVisible();
      await expect(addDialog.getByRole("heading", { name: "Replace Anthropic key" })).toBeVisible();
      await addDialog.getByLabel("New API key").fill(replacementAnthropicKey);
      await addDialog.locator('[data-slot="add-provider-submit"]').click();
      await expect(addDialog.locator('[data-slot="add-provider-manage"]')).toBeVisible({
        timeout: 15_000,
      });
      await expect(addDialog).toContainText("••••3322");
      await addDialog.getByRole("button", { name: "Close" }).click();
      await expect(addDialog).toBeHidden();
      await expect(headerStatus).toHaveCount(0);
      await expect(fixCard).toHaveCount(0);

      fakeAnthropic.setReplyText(({ model }) => `Anthropic recovered reply from ${model}`);
      await composer.fill("Ping after replace");
      await composer.press("Enter");
      await expect(page.getByText("Anthropic recovered reply from claude-opus-4-6")).toBeVisible({
        timeout: 20_000,
      });

      // 6f. Disconnect Anthropic via Settings > Models, switching Nova back to Codex atomically.
      const modelsUrl = new URL(localEnv.href);
      modelsUrl.searchParams.set("settings", "models");
      await page.goto(modelsUrl.href, { waitUntil: "domcontentloaded" });
      const modelsPage = page.locator('[data-slot="models-settings-page"]');
      await expect(modelsPage).toBeVisible({ timeout: 15_000 });
      const anthModelsRow = modelsPage.locator(
        '[data-slot="models-provider-row"][data-provider-id="anthropic"]',
      );
      await expect(anthModelsRow).toBeVisible({ timeout: 15_000 });
      await expect(anthModelsRow).toContainText("Used by Nova");
      await anthModelsRow.locator('[data-slot="models-provider-row-trigger"]').click();
      await expect(addDialog.locator('[data-slot="add-provider-manage"]')).toBeVisible();
      await addDialog.locator('[data-slot="add-provider-disconnect-trigger"]').click();
      await expect(addDialog.getByRole("heading", { name: "Disconnect Anthropic?" })).toBeVisible();
      await expect(addDialog).toContainText("Nova uses it; choose what it thinks with instead.");
      await expect(
        addDialog.locator('[data-slot="add-provider-replacement-picker"]'),
      ).toContainText("Codex · coding plan");
      await addDialog.locator('[data-slot="add-provider-disconnect-confirm"]').click();
      await expect(addDialog).toBeHidden({ timeout: 15_000 });
      await expect(anthModelsRow).toHaveCount(0);

      const botId = z
        .object({ bots: z.array(z.object({ id: z.string() })).length(1) })
        .parse(await (await owner("/api/bots", {})).json()).bots[0]?.id;
      const afterDisconnect = z
        .object({
          credentials: z.array(z.unknown()),
          botModel: z.object({
            brain: z.object({ mode: z.string(), cliKind: z.string().optional() }),
          }),
        })
        .parse(await (await owner("/api/models/overview", { botId })).json());
      expect(afterDisconnect.credentials).toHaveLength(0);
      expect(afterDisconnect.botModel.brain).toMatchObject({
        mode: "subscription_cli",
        cliKind: "codex",
      });

      // 7. Legacy credential write routes are removed and custom endpoints enforce public HTTPS (SSRF guard).
      expect((await owner("/api/models/credentials/upsert", {})).status).toBe(404);
      expect((await owner("/api/models/credentials/delete", {})).status).toBe(404);

      const plainHttpRes = await owner("/api/models/credentials/connect-custom", {
        protocol: "openai-completions",
        baseUrl: "http://api.example.com/v1",
        modelId: "gpt-4o-mini",
        apiKey: "sk-custom-test-1234",
      });
      expect(plainHttpRes.status).toBe(400);
      expect(await plainHttpRes.text()).toContain("HTTPS");

      const loopbackRes = await owner("/api/models/credentials/connect-custom", {
        protocol: "openai-completions",
        baseUrl: "https://127.0.0.1:8443/v1",
        modelId: "gpt-4o-mini",
        apiKey: "sk-custom-test-1234",
      });
      expect(loopbackRes.status).toBe(400);
      expect(await loopbackRes.text()).toContain("private or reserved");
    } finally {
      await localEnv?.dispose();
      await fakeAnthropic?.close();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
  test("Sign in opens a terminal running the agent's login command and readiness follows its exit", async ({
    browser,
    page,
  }) => {
    test.skip(
      !process.env.SIGO_TEST_HC,
      "Requires SIGO_TEST_HC pointing to an isolated herdr-core binary",
    );
    const root = mkdtempSync("/tmp/sigo-sign-in-e2e-");
    const fakeBin = join(root, "fake-bin");
    mkdirSync(fakeBin, { recursive: true });
    for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
      writeFileSync(join(root, profile), `export PATH="${fakeBin}:$PATH"\n`);
    }
    // Codex is installed but signed out. `codex login` signs in at once, then stays open (like a login
    // waiting on the browser) until the test releases it.
    const signedIn = join(root, "codex-signed-in");
    const release = join(root, "codex-login-release");
    const argv = join(root, "codex-login-argv.txt");
    const codex = join(fakeBin, "codex");
    writeFileSync(
      codex,
      [
        "#!/bin/sh",
        'if [ "$1" = "--version" ]; then echo "codex 0.99.0"; exit 0; fi',
        `if [ "$1" = "login" ] && [ "$2" = "status" ]; then [ -e '${signedIn}' ]; exit $?; fi`,
        'if [ "$1" = "login" ]; then',
        `  printf '%s %s\\n' "$0" "$*" > '${argv}'`,
        "  echo 'Waiting for you to sign in in the browser...'",
        `  : > '${signedIn}'`,
        `  while [ ! -e '${release}' ]; do sleep 0.1; done`,
        "  exit 0",
        "fi",
        "exit 2",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    chmodSync(codex, 0o755);

    const core = await startCore(join(root, "core"), "sign-in-e2e");
    let localEnv: BrowserBotEnvironment | undefined;

    try {
      localEnv = await startBrowserBotEnvironment({ browser, root, coreSocket: core.socketPath });
      await localEnv.signIn(page);
      const owner = await localEnv.owner();
      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });

      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      await sidebar.locator('[data-slot="bots-empty-new"]').click();
      const dialog = page.locator('[data-slot="new-bot-dialog"]');
      await dialog.getByLabel("Name").fill("Iris");
      await dialog.getByRole("button", { name: /^Create/ }).click();
      await expect(dialog).toBeHidden();

      await page.locator('[data-slot="bot-header-capsule"]').click();
      const homePanel = page.locator('[data-slot="bot-home-panel"]');
      await homePanel.getByRole("button", { name: "Bot settings" }).click();
      const section = homePanel.locator('[data-slot="bot-model-settings"]');
      const providerLine = section.locator(
        '[data-slot="bot-model-provider-row"] [data-slot="model-readiness"]',
      );
      await section.locator('[data-slot="bot-model-provider"]').click();
      const codexOption = page.locator(
        '[data-slot="bot-model-provider-option"][data-coding-plan="codex"]',
      );
      await expect(codexOption.locator('[data-slot="model-readiness"]')).toHaveText(
        "Sign in required",
        { timeout: 20_000 },
      );
      await codexOption.click();
      await expect(providerLine).toHaveText("Sign in required");
      await designShot(page, "signIn");

      // Sign in opens the login terminal on this computer: the discovered Codex runs `login`.
      await section.getByRole("button", { name: "Sign in" }).click();
      const peek = page.locator(".terminal-peek");
      await expect(peek).toBeVisible({ timeout: 20_000 });
      await expect.poll(() => existsSync(argv), { timeout: 20_000 }).toBe(true);
      expect(readFileSync(argv, "utf8")).toBe(`${codex} login\n`);
      await expect(peek).toContainText("type to take control");
      await page.screenshot({ path: test.info().outputPath("sign-in-terminal.png") });
      await expect(peek).not.toContainText("Terminal connection closed");
      // The login finishes and its terminal exits: readiness turns Ready without any rescan.
      const botId = z
        .object({ bots: z.array(z.object({ id: z.string() })).length(1) })
        .parse(await (await owner("/api/bots", {})).json()).bots[0]?.id;
      writeFileSync(release, "");
      await expect
        .poll(
          async () => {
            const view = z.object({ modelReadiness: z.object({ state: z.string() }) }).parse(
              await (
                await owner(BOT_API_PATHS.get, {
                  botId,
                  protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
                })
              ).json(),
            );
            return view.modelReadiness.state;
          },
          { timeout: 20_000 },
        )
        .toBe("ready");
      await page.goBack();
      const capsule = page.locator('[data-slot="bot-header-capsule"]');
      await expect(capsule).toBeVisible();
      if ((await capsule.getAttribute("aria-expanded")) !== "true") {
        await capsule.click();
      }
      await expect(homePanel).toBeVisible();
      if (!(await section.isVisible())) {
        await homePanel.getByRole("button", { name: "Bot settings" }).click();
      }
      await expect(providerLine).toHaveAttribute("data-state", "ready");
    } finally {
      await localEnv?.dispose();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

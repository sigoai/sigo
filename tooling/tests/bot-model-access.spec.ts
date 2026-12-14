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

import {
  BOT_API_PATHS,
  BOT_CONVERSATION_PROTOCOL_VERSION,
} from "../../contexts/bots/src/contract.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startFakeModelProvider, type FakeModelProvider } from "./fake-model-provider.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// SIGO-374 / SIGO-637 / SIGO-804: the Bot settings `Bot model` section (ADR-0057, ADR-0070,
// decision 0122, decision 0132). One unified radio list of coding plans and connected API keys
// without mode tabs: each coding plan shows its Model readiness and fix, discovery refreshes on
// its own when the window regains focus, a used-up limit reads `Limit reached` with its reset
// time, `Add provider` verifies keys before saving, and switching models in the inline curated
// Model picker immediately changes the model used on the Bot's next reply. SIGO-639: `Sign in`
// opens a terminal running the agent's own login command, and readiness turns `Ready` on its own
// when that terminal exits.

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

test.describe("Bot model settings and Model readiness (SIGO-374, SIGO-637, SIGO-804)", () => {
  test.setTimeout(90_000);

  test("readiness follows an external install, a used-up limit, and saved API keys", async ({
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
    const badAnthropicKey = "sk-ant-playwright-wrong-0000";
    const core = await startCore(join(root, "core"), "model-e2e");
    let fakeAnthropic: FakeModelProvider | undefined;
    let localEnv: LocalEnvironment | undefined;

    try {
      fakeAnthropic = await startFakeModelProvider({
        validApiKeys: [validAnthropicKey],
        replyText: ({ model }) => `Anthropic verified reply from ${model}`,
      });
      localEnv = await startLocalEnvironment({
        root,
        coreSocket: core.socketPath,
        env: {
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

      // 2. Single unified radio list without mode tabs: no coding plan is installed -> `noModel` guidance and Codex reads `Not found`.
      await expect(section.locator('[data-slot="bot-model-type"]')).toHaveCount(0);
      const modelGroup = section.getByRole("radiogroup", { name: "Bot model" });
      const codexRow = section.locator('[data-slot="coding-plan-row"][data-coding-plan="codex"]');
      await expect(section).toContainText(
        "Nothing on this computer can answer yet. Sign in to a coding plan, or add a provider with your API key.",
      );
      await expect(codexRow.locator('[data-slot="model-readiness"]')).toHaveText("Not found");
      await expect(codexRow.getByRole("link", { name: "Install guide" })).toBeVisible();
      await expect(section.locator('[data-slot="bot-model-footnote"]')).toContainText(
        "Coding plans checked on this computer",
      );
      await expect(section.locator('[data-slot="bot-model-footnote"]')).toContainText(
        "API keys stay on that computer. Routines use the same model.",
      );
      for (const retired of RETIRED_COPY) {
        await expect(homePanel).not.toContainText(retired);
      }
      await designShot(page, "noModel");

      // 3. Install Codex outside Sigo, then return to the window: discovery refreshes on focus.
      const codexShim = join(fakeBin, "codex");
      writeFileSync(codexShim, "#!/bin/sh\necho 'codex 0.99.0'\n", { mode: 0o755 });
      chmodSync(codexShim, 0o755);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(codexRow.locator('[data-slot="model-readiness"]')).toHaveText("Ready", {
        timeout: 20_000,
      });

      // 4. Choose Codex as the Bot model.
      await modelGroup.getByRole("radio", { name: "Codex" }).click();
      await expect(modelGroup.getByRole("radio", { name: "Codex" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(section).not.toContainText("Nothing on this computer can answer yet");
      await designShot(page, "ready");

      // 5. Codex reports its limit used up: readiness is pushed as `Limit reached` with the reset.
      const reportRes = await owner("/api/models/quota/report", {
        subscriptionKey: "cli:codex",
        resetsAt: Date.now() + 30 * 60_000,
        reason: "5-hour usage limit reached",
      });
      expect(reportRes.status).toBe(200);
      await expect(codexRow.locator('[data-slot="model-readiness"]')).toContainText(
        /^Limit reached · resets \d{1,2}:\d{2}/,
      );
      await designShot(page, "limitReached");
      expect(
        (await owner("/api/models/quota/clear", { subscriptionKey: "cli:codex" })).status,
      ).toBe(200);
      await expect(codexRow.locator('[data-slot="model-readiness"]')).toHaveText("Ready");

      // 6. Add provider row at the end of the radio list verifies API keys against Anthropic before
      // saving; wrong key fails without saving, valid key connects and switches Nova to the
      // recommended model, and switching models in the inline Model picker changes Nova's next reply.
      await section.locator('[data-slot="add-provider-row-button"]').click();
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

      const savedRow = section.locator('[data-slot="saved-credential-row"]');
      await expect(savedRow).toHaveCount(1);
      await expect(savedRow).toContainText("Anthropic");
      await expect(savedRow).toContainText("API key ••••7766");
      await expect(savedRow).not.toContainText(validAnthropicKey);
      await expect(modelGroup.getByRole("radio", { name: "Anthropic" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      const modelPicker = savedRow.locator('[data-slot="bot-model-picker"]');
      await expect(modelPicker).toBeVisible();
      await expect(modelPicker).toContainText("Claude Sonnet 4.6");
      await designShot(page, "keyReady");

      const overviewText = await (await owner("/api/models/overview", {})).text();
      expect(overviewText).toContain("Anthropic");
      expect(overviewText).toContain("7766");
      expect(overviewText).not.toContain(validAnthropicKey);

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

      // 6d. Switch models via the inline Model picker and verify Nova's very next reply uses the new model.
      await page.locator('[data-slot="bot-header-capsule"]').click();
      await homePanel.getByRole("button", { name: "Bot settings" }).click();
      await expect(modelPicker).toBeVisible();
      await modelPicker.click();
      await expect(
        page.locator('[data-slot="bot-model-picker-option"][data-model-id="claude-sonnet-4-6"]'),
      ).toContainText("Recommended");
      await page
        .locator('[data-slot="bot-model-picker-option"][data-model-id="claude-opus-4-6"]')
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

      // 7. Custom endpoints on host daemon must still enforce public HTTPS (SSRF guard).
      const plainHttpRes = await owner("/api/models/credentials/upsert", {
        label: "Bad Plain HTTP",
        provider: "custom",
        mode: "custom_https",
        baseUrl: "http://api.example.com/v1",
        modelId: "gpt-4o-mini",
        apiKey: "sk-custom-test-1234",
      });
      expect(plainHttpRes.status).toBe(400);
      expect(await plainHttpRes.text()).toContain("HTTPS");

      const loopbackRes = await owner("/api/models/credentials/upsert", {
        label: "Bad Loopback",
        provider: "custom",
        mode: "custom_https",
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
    let localEnv: LocalEnvironment | undefined;

    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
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
      const codexRow = section.locator('[data-slot="coding-plan-row"][data-coding-plan="codex"]');
      await expect(codexRow.locator('[data-slot="model-readiness"]')).toHaveText(
        "Sign in required",
        { timeout: 20_000 },
      );
      await section
        .getByRole("radiogroup", { name: "Bot model" })
        .getByRole("radio", {
          name: "Codex",
        })
        .click();
      await designShot(page, "signIn");

      // Sign in opens the login terminal on this computer: the discovered Codex runs `login`.
      await codexRow.getByRole("button", { name: "Sign in" }).click();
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
      await expect(page.locator('[data-slot="bot-header-capsule"]')).toBeVisible();
      if (!(await section.isVisible())) {
        if (!(await homePanel.isVisible()))
          await page.locator('[data-slot="bot-header-capsule"]').click();
        await homePanel.getByRole("button", { name: "Bot settings" }).click();
      }
      await expect(codexRow.locator('[data-slot="model-readiness"]')).toHaveText("Ready");
    } finally {
      await localEnv?.dispose();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

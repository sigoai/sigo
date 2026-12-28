import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test as base, type Page } from "@playwright/test";
import { z } from "zod";

import { createBotConversationStore } from "../../contexts/bots/src/client.ts";
import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  botReplyText,
  botStreamEventSchema,
  createBotResponseSchema,
  getBotResponseSchema,
  sendBotMessageResponseSchema,
  type BotStreamEvent,
} from "../../contexts/bots/src/contract.ts";
import { startScriptedClaude } from "./bot-streaming-fixture.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { startCore } from "./core-fixture.ts";
import {
  createDevice,
  environmentRequest,
  environmentStream,
  proveDevice,
} from "./environment-client.ts";
import { startLinkedEnvironment } from "./linked-environment.ts";
import { localOwnerFetch } from "./local-environment.ts";
import { isProtoTestBackend } from "./proto-backend/index.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";

const botName = "Iris";
const live = (page: Page) => page.locator('[data-slot="bot-streaming-reply"]');
const settled = (page: Page) => page.locator('[data-slot="bot-assistant-message"]').last();
const stop = (page: Page) => page.getByRole("button", { name: `Stop ${botName}`, exact: true });
const activity = (page: Page) => page.locator('[data-slot="bot-live-activity"]');

async function disposeRuntime(cleanup: readonly (() => void | Promise<void>)[]) {
  const errors: unknown[] = [];
  for (const dispose of cleanup) {
    try {
      await dispose();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw new AggregateError(errors, "Isolated runtime teardown failed");
}

const test = base.extend<{
  runtime: {
    environment: BrowserBotEnvironment;
    model: Awaited<ReturnType<typeof startScriptedClaude>>;
  };
  bot: {
    model: Awaited<ReturnType<typeof startScriptedClaude>>;
    send(prompt: string): Promise<void>;
    join(): Promise<Page>;
  };
}>({
  runtime: async ({ browser, page }, use, testInfo) => {
    const root = mkdtempSync("/tmp/sigo-live-reply-");
    const cleanup: Array<() => void | Promise<void>> = [
      () => rmSync(root, { recursive: true, force: true }),
    ];
    try {
      const core = await startCore(join(root, "core"), "live-reply");
      cleanup.unshift(() => core.stop());
      const monitor = core.monitor;
      if (!monitor) throw new Error("Expected a real PTY probe");
      await expect.poll(() => existsSync(monitor)).toBe(true);
      const probe = await core.probe();
      expect(probe.pid).toBeGreaterThan(0);
      expect(probe.keys).toBe("");
      await testInfo.attach("isolated-core-probe", {
        body: JSON.stringify(probe),
        contentType: "application/json",
      });
      const model = await startScriptedClaude(root);
      cleanup.unshift(() => model.dispose());
      const environment = await startBrowserBotEnvironment({
        browser,
        root,
        coreSocket: core.socketPath,
        env: { SHELL: "/bin/bash" },
      });
      cleanup.unshift(() => environment.dispose());
      await environment.signIn(page);
      await page.goto(environment.href, { waitUntil: "domcontentloaded" });
      await use({ environment, model });
    } finally {
      await disposeRuntime(cleanup);
    }
  },
  bot: async ({ page, browser, runtime: { environment, model } }, use) => {
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await sidebar.locator('[data-slot="bots-empty-new"]').click();
    const dialog = page.locator('[data-slot="new-bot-dialog"]');
    await dialog.getByLabel("Name").fill(botName);
    await dialog.getByRole("button", { name: /^Create/ }).click();
    await expect(page).toHaveURL(/\/bots\/bot_[a-f0-9]+(?:\?|$)/);
    const href = page.url();
    const botId = z
      .string()
      .regex(/^bot_[a-f0-9]+$/)
      .parse(new URL(href).pathname.split("/").at(-1));
    const owner = await environment.owner();
    expect((await owner("/api/models/cli/detect")).status).toBe(200);
    expect(
      (
        await owner("/api/models/slots/update", {
          botId,
          brain: {
            mode: "subscription_cli",
            provider: "claude-agent-sdk",
            modelId: "claude-haiku-4-5",
            cliKind: "claude-code",
          },
        })
      ).status,
    ).toBe(200);
    const peer = await browser.newContext({ reducedMotion: "reduce" });
    try {
      await use({
        model,
        async send(prompt) {
          const composer = page.getByLabel(`Message ${botName}`);
          await composer.fill(prompt);
          await composer.press("Enter");
          await expect(stop(page)).toBeVisible();
          await expect.poll(model.connected).toBe(true);
        },
        async join() {
          const otherPage = await peer.newPage();
          await environment.signIn(otherPage);
          await otherPage.goto(href, { waitUntil: "domcontentloaded" });
          return otherPage;
        },
      });
    } finally {
      await peer.close();
    }
  },
});

test.describe("Bot Live reply through Companion (SIGO-675)", () => {
  test.skip(
    !process.env.SIGO_TEST_HC,
    "Requires SIGO_TEST_HC pointing to an isolated herdr-core binary",
  );
  test.setTimeout(60_000);

  test("renders incremental Markdown, catches up both clients, and resumes following", async ({
    page,
    bot,
  }, testInfo) => {
    const reply = live(page);
    const scroll = page.locator('[data-slot="bot-timeline-scroll"]');
    const jump = page.getByRole("button", { name: "Jump to latest" });
    const top = () => scroll.evaluate((el) => el.scrollTop);
    const gap = () => scroll.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);

    await bot.send("Summarize the browser checks");
    await expect(activity(page).getByRole("button", { name: /^Thinking/ })).toBeVisible();
    bot.model.send("# Browser checks\n\n**Safari");
    await expect(reply.getByRole("heading", { name: "Browser checks" })).toBeVisible();
    await expect(reply.locator("strong")).toHaveText("Safari");

    const rows = Array.from({ length: 38 }, (_, i) => `Verified browser case ${i + 1}.`);
    bot.model.send(`** passed.\n\n${rows.join("\n\n")} ![Remote image](${bot.model.imageUrl})\n\n`);
    const snapshot = ["Safari passed.", ...rows];
    await expect(reply.locator("p")).toHaveText(snapshot);

    // The source is still open and will emit nothing until both clients render the snapshot.
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(reply.locator("p")).toHaveText(snapshot);
    await expect(stop(page)).toBeVisible();
    const other = await bot.join();
    await expect(live(other).locator("p")).toHaveText(snapshot);
    await expect(stop(other)).toBeVisible();
    await expect.poll(gap).toBeLessThanOrEqual(2);

    await scroll.hover();
    await page.mouse.wheel(0, -100_000);
    await expect(jump).toBeVisible();
    await expect.poll(top).toBeLessThanOrEqual(2);
    bot.model.send("Detached checkpoint.\n\n");
    const detached = [...snapshot, "Detached checkpoint."];
    await expect(reply.locator("p")).toHaveText(detached);
    await expect(live(other).locator("p")).toHaveText(detached);
    await expect.poll(top).toBeLessThanOrEqual(2);
    await page.screenshot({ path: testInfo.outputPath("live-detached.png") });

    await jump.click();
    await expect(jump).toBeHidden();
    await expect.poll(gap).toBeLessThanOrEqual(2);
    bot.model.send("Following checkpoint.");
    const complete = [...detached, "Following checkpoint."];
    for (const viewer of [page, other]) {
      await expect(live(viewer).locator("p")).toHaveText(complete);
      await expect(stop(viewer)).toBeVisible();
    }
    await expect.poll(gap).toBeLessThanOrEqual(2);

    bot.model.finish();
    for (const viewer of [page, other]) {
      await expect(live(viewer)).toHaveCount(0);
      await expect(activity(viewer)).toHaveCount(0);
      await expect(settled(viewer).getByRole("heading")).toHaveText("Browser checks");
      await expect(settled(viewer).locator("p")).toHaveText(complete);
      // It changed nothing for its owner, so nothing is told of what it did (decision 0220).
      await expect(viewer.getByText(/^Worked for /)).toHaveCount(0);
    }
    await expect(settled(page).getByRole("img")).toHaveCount(0);
    expect(bot.model.imageRequests()).toBe(0);
    await page.screenshot({ path: testInfo.outputPath("settled.png") });
  });

  test("stops the still-open provider stream and keeps identical partial replies", async ({
    page,
    bot,
  }, testInfo) => {
    await bot.send("Start a reply I can stop");
    bot.model.send("**Kept** exactly once.");
    await expect(live(page)).toHaveText("Kept exactly once.");
    const other = await bot.join();
    for (const viewer of [page, other]) {
      await expect(live(viewer)).toHaveText("Kept exactly once.");
      await expect(stop(viewer)).toBeVisible();
    }

    // Stop from the joining client. The producer has not sent a result or closed its response.
    if (isProtoTestBackend()) {
      await stop(other).click();
    } else {
      const stopped = other.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/bots/stop" &&
          response.request().method() === "POST",
      );
      await stop(other).click();
      expect((await stopped).status()).toBe(200);
    }
    await expect.poll(bot.model.disconnected).toBe(true);
    for (const viewer of [page, other]) {
      await expect(live(viewer)).toHaveCount(0);
      await expect(settled(viewer)).toHaveText("Kept exactly once.");
      await expect(settled(viewer).locator("strong")).toHaveText("Kept");
      await expect(viewer.getByText("Stopped", { exact: true })).toBeVisible();
      await expect(stop(viewer)).toBeHidden();
      await viewer.screenshot({
        path: testInfo.outputPath(viewer === page ? "stopped-original.png" : "stopped-joined.png"),
      });
    }
  });
});

test("reconnects and settles a Bot reply through the encrypted Relay", async ({ browser }) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core binary");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-bot-relay-");
  const cleanup: Array<() => void | Promise<void>> = [
    () => rmSync(root, { recursive: true, force: true }),
  ];
  try {
    const core = await startCore(join(root, "core"), "bot-relay");
    cleanup.unshift(() => core.stop());
    const model = await startScriptedClaude(root);
    cleanup.unshift(() => model.dispose());
    const linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: core.socketPath,
      env: { SHELL: "/bin/bash" },
    });
    cleanup.unshift(() => linked.dispose());
    const owner = await localOwnerFetch(join(root, "state"), await linked.hostDaemon.origin);
    const created = await owner(BOT_API_PATHS.create, {
      name: botName,
      preset: "blank",
      avatar: { seed: 1, tone: 1 },
    });
    expect(created.status).toBe(200);
    const { bot } = createBotResponseSchema.parse(await created.json());
    const botId = bot.id;
    expect((await owner("/api/models/cli/detect")).status).toBe(200);
    expect(
      (
        await owner("/api/models/slots/update", {
          botId,
          brain: {
            mode: "subscription_cli",
            provider: "claude-agent-sdk",
            modelId: "claude-haiku-4-5",
            cliKind: "claude-code",
          },
        })
      ).status,
    ).toBe(200);
    const device = await createDevice();
    const session = await linked.trust(device);
    const unauthorized = await environmentRequest(linked.target, BOT_API_PATHS.get, { botId });
    expect(unauthorized.status).toBe(401);

    const client = createBotConversationStore(botId);
    const connect = async () => {
      const proof = await proveDevice(linked.target, device, "bots", session);
      const stream = await environmentStream(
        linked.target,
        BOT_API_PATHS.stream,
        { ...proof, botId, protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION },
        session,
      );
      cleanup.unshift(stream.close);
      expect(stream.status).toBe(200);
      return {
        close: stream.close,
        async takeUntil(predicate: (event: BotStreamEvent) => boolean) {
          while (true) {
            const line = await stream.lines.next();
            if (line.done) throw new Error("Relay stream closed before the expected Bot event");
            const event = botStreamEventSchema.parse(line.value);
            client.apply(event);
            if (predicate(event)) return;
          }
        },
      };
    };

    const sent = await owner(BOT_API_PATHS.message, {
      botId,
      operationId: "relay-live-reply",
      text: "Test the encrypted reply",
    });
    expect(sent.status).toBe(200);
    const { turnId } = sendBotMessageResponseSchema.parse(await sent.json());
    await expect.poll(model.connected).toBe(true);
    model.send("Through Relay");
    const first = await connect();
    await first.takeUntil(
      () =>
        client
          .getState()
          .view.activeTurn?.parts.some(
            (part) => part.kind === "text" && part.text === "Through Relay",
          ) === true,
    );
    first.close();
    client.disconnect();

    const resumed = await connect();
    await resumed.takeUntil((event) => event.kind === "snapshot");
    expect(client.getState().view.activeTurn?.parts).toContainEqual({
      kind: "text",
      id: "reply",
      text: "Through Relay",
    });
    model.send(" and back.");
    await resumed.takeUntil((event) => event.kind === "part_delta" && event.delta === " and back.");
    resumed.close();
    client.disconnect();
    model.finish();

    const getProof = () => proveDevice(linked.target, device, "bots", session);
    await expect
      .poll(async () => {
        const reply = await environmentRequest(
          linked.target,
          BOT_API_PATHS.get,
          { ...(await getProof()), botId, protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION },
          session,
        );
        const conversation = getBotResponseSchema.parse(reply.body);
        return conversation.items.findLast(
          (item) => item.kind === "assistant_message" && item.turnId === turnId,
        )?.kind;
      })
      .toBe("assistant_message");
    const finished = await connect();
    await finished.takeUntil((event) => event.kind === "snapshot");
    const reply = client.store.getState().completedReply;
    expect(reply?.turnId).toBe(turnId);
    expect(reply && botReplyText(reply.parts)).toBe("Through Relay and back.");
    expect(client.getState().view.activeTurn).toBeNull();
  } finally {
    await disposeRuntime(cleanup);
  }
});

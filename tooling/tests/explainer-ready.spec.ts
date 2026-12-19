import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import type { PublishExplainer } from "../../contexts/explainers/src/contract.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { cleanUp, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLocalEnvironment } from "./local-environment.ts";

const theme = process.env.SIGO_READY_THEME === "dark" ? "dark" : "light";
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: theme });
const enabled = { SIGO_EXPLAINERS_ENABLED: "true" };

async function captureReaderShot(page: Page, view: "ready" | "peek" | "pane") {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  await expect(page.locator("html")).toHaveClass(
    theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b).*$/,
  );
  await recordDesignShot(page, { board: "DeskExplainerReader", state: { view }, theme });
}

async function publish(service: TestService, token: string, payload: PublishExplainerInput) {
  const response = await service.fetch("/v1/explainers", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, sourceNote: "Based on the server retry contract." }),
  });
  expect(response.status).toBe(201);
  return z.object({ id: z.uuid(), version: z.number().int() }).parse(await response.json());
}

type PublishExplainerInput = Omit<PublishExplainer, "sourceNote">;

function content(page: Page) {
  return page.frameLocator('iframe[title="Explainer content"]');
}

test("announces an Explainer without changing the publishing PTY", async ({
  context,
  page,
  browserName,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires the real isolated herdr-core PTY probe.");
  test.skip(browserName !== "chromium", "Uses Chromium's native IME composition controls.");
  test.skip(process.platform !== "darwin", "Exercises the macOS shortcut on macOS.");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-ready-");
  const core = await startCore(join(root, "core"), "explainer-ready", undefined, {
    extraTerminals: ["other-terminal"],
  });
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  let service: TestService | undefined;
  try {
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({
      root,
      coreSocket: core.socketPath,
      env: { SIGO_WEB_ASSETS: new URL("../../apps/web/dist", import.meta.url).pathname },
    });
    ({ service } = await startLocalService({ webOrigin: local.origin, bindings: enabled }));
    const database = await service.d1();
    const owner = await createTestAccount(database);
    const environmentId = local.environmentId;
    await database
      .prepare(
        "INSERT INTO environment_links (environment_id, account_id, public_key, name, linked_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(environmentId, owner.accountId, "explainer-ready-test", "Isolated computer", Date.now())
      .run();
    await local.signIn(page);
    const localOwner = await local.owner();
    const directory = z
      .object({ cores: z.array(z.object({ coreId: z.string() })) })
      .parse(await (await localOwner("/api/terminals")).json());
    const coreId = directory.cores[0]?.coreId;
    if (!coreId) throw new Error("The isolated terminal core did not register.");
    const activeService = service;
    const publishFrom = (title: string, address = "t7", id?: string, fileKey = "a".repeat(64)) =>
      publish(activeService, owner.sessionToken, {
        id,
        title,
        html: `<meta name="color-scheme" content="light dark"><h1>${title}</h1><p>A terminal keeps running while you read.</p>`,
        origin: {
          environmentId,
          terminal: { coreId, address },
          conversation: { agent: "codex", id: address },
        },
        fileKey,
        publishId: randomUUID(),
      });
    const initial = await publishFrom("Earlier publication", "t7", undefined, "b".repeat(64));
    let accountSocket: WebSocketRoute | undefined;
    let connections = 0;
    let reconnectGate: Promise<void> | undefined;
    await page.routeWebSocket("**/v1/explainers/sync", async (socket) => {
      await reconnectGate;
      socket.connectToServer();
      accountSocket = socket;
      connections++;
    });
    const entry = new URL(local.href);
    entry.searchParams.set("service", service.origin.origin);
    await signInAs(page, service, owner.sessionToken);
    await page.goto(entry.href);
    await page.getByRole("link", { name: "Explainers", exact: true }).click();
    await expect(page.getByText("Earlier publication", { exact: true }).first()).toBeVisible();
    await page.getByRole("link", { name: "explainer-ready", exact: true }).click();

    const input = page.getByRole("textbox", { name: "Terminal input" });
    await input.fill("a");
    await expect.poll(async () => (await core.probe()).keys).toBe("61");
    const baseline = await core.probe();
    expect(baseline.pid).toBeGreaterThan(0);
    const ready = page.locator('[data-slot="explainer-ready-card"]');
    const unread = page.locator('[data-slot="explainer-unread"]');
    const peek = page.getByRole("dialog", { name: "Explainer Peek" });
    const unchanged = async (keys = baseline.keys) => {
      const current = await core.probe();
      expect(current.grid).toEqual(baseline.grid);
      expect(current.winches).toBe(baseline.winches);
      expect(current.keys).toBe(keys);
    };
    await expect(ready).toHaveCount(0);
    await expect(unread).toHaveCount(0);
    const beforeReconnect = connections;
    let reconnect = () => {};
    reconnectGate = new Promise<void>((resolve) => {
      reconnect = resolve;
    });
    let away: Awaited<ReturnType<typeof publishFrom>>;
    try {
      if (!accountSocket) throw new Error("Expected the owner Explainer replica socket.");
      await accountSocket.close();
      away = await publishFrom("Background Explainer", "t8", initial.id);
    } finally {
      reconnect();
    }
    await expect.poll(() => connections).toBeGreaterThan(beforeReconnect);
    await expect(unread).toBeVisible();
    await expect(ready).toHaveCount(0);
    await expect(peek).toHaveCount(0);
    await expect(input).toBeFocused();
    await unchanged();

    const first = await publishFrom("How a terminal reaches your phone");
    await expect(ready).toBeVisible();
    await expect(peek).toHaveCount(0);
    await expect(input).toBeFocused();
    await unchanged();
    const cardBox = await ready.boundingBox();
    const inputBox = await input.boundingBox();
    if (!cardBox || !inputBox) throw new Error("Expected a visible ready card and terminal caret.");
    expect(cardBox.width).toBe(304);
    expect(
      cardBox.y >= inputBox.y + inputBox.height || cardBox.y + cardBox.height <= inputBox.y,
    ).toBe(true);
    await captureReaderShot(page, "ready");
    await ready.getByRole("button", { name: /Open/ }).click();
    await expect(peek).toBeFocused();
    expect((await peek.boundingBox())?.width).toBe(820);
    await expect(
      content(page).getByRole("heading", { name: "How a terminal reaches your phone" }),
    ).toBeVisible();
    await expect(ready).toHaveCount(0);
    await expect(unread).toBeVisible();
    await unchanged();
    await captureReaderShot(page, "peek");
    await page.keyboard.down("Escape");
    await page.keyboard.down("Escape");
    await page.keyboard.up("Escape");
    await expect(input).toBeFocused();
    await expect(peek).toHaveCount(0);
    await unchanged();

    const second = await publishFrom("Terminal explainer revision", "t7", first.id);
    await expect(ready.getByRole("status").getByText("Terminal explainer revision")).toBeVisible();
    await page.keyboard.press("Meta+Shift+X");
    await expect(peek).toBeFocused();
    await expect(
      content(page).getByRole("heading", { name: "Terminal explainer revision" }),
    ).toBeVisible();
    await unchanged();
    const frame = content(page).locator("body");
    await frame.click();
    await page.keyboard.down("Escape");
    await page.keyboard.down("Escape");
    await page.keyboard.up("Escape");
    await expect(peek).toHaveCount(0);
    await expect(input).toBeFocused();
    await unchanged();

    await publishFrom("Ready during composition", "t7", second.id);
    await expect(ready.getByRole("status").getByText("Ready during composition")).toBeVisible();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "ni", selectionStart: 2, selectionEnd: 2 });
    await expect(ready).toBeVisible();
    await unchanged();
    await cdp.send("Input.insertText", { text: "你" });
    await expect(ready).toHaveCount(0);
    await expect(unread).toBeVisible();
    const afterTyping = baseline.keys + Buffer.from("你").toString("hex");
    await expect.poll(async () => (await core.probe()).keys).toBe(afterTyping);
    await unchanged(afterTyping);

    await publishFrom("Pin this Explainer", "t7", second.id);
    await ready.getByRole("button", { name: /Open/ }).click();
    await expect(content(page).getByRole("heading", { name: "Pin this Explainer" })).toBeVisible();
    await peek.getByRole("button", { name: /Open as pane/ }).click();
    const pinned = page.getByRole("region", { name: "Explainer pane" });
    await expect(pinned).toBeFocused();
    await expect(peek).toHaveCount(0);
    await captureReaderShot(page, "pane");
    await unchanged(afterTyping);
    await pinned.getByRole("button", { name: "Close pane" }).click();
    await expect(input).toBeFocused();
    await unchanged(afterTyping);

    await page.getByRole("link", { name: /Explainers/ }).click();
    await page.getByRole("link", { name: /Background Explainer/ }).click();
    await expect(
      content(page).getByRole("heading", { name: "Background Explainer" }),
    ).toBeVisible();
    await expect(unread).toHaveCount(0);
    expect(away.id).toBe(initial.id);
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => service?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

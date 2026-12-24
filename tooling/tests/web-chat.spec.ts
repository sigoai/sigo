import { mkdtempSync, rmSync } from "node:fs";
import { crc32 } from "node:zlib";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { cleanUp } from "./core-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { shapeSecureInboxRelay, useRelayProxy } from "./secure-inbox-relay-proxy.ts";
import { storedText } from "./stored-text.ts";
import {
  agentRecord,
  queuedRecord,
  startWebChatCore,
  toolResultRecord,
  userRecord,
  type WebChatAgent,
} from "./web-chat-agent.ts";
import { sidebarOf, signOutFromSidebar } from "./web-shell-page.ts";
import { space, writeSpaces } from "./web-spaces.ts";
import { openTerminal } from "./web-terminal-page.ts";

// Chat in the Web workbench (SIGO-1282): a real isolated core and Host daemon, the local Relay, and a stand-in for
// Claude Code that logs each message and each answer it receives.

const hc = process.env.SIGO_TEST_HC;
test.skip(!hc, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(120_000);

let root: string;
let core: ReturnType<typeof startWebChatCore>;
let linked: LinkedEnvironment;
const pages: Page[] = [];

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-web-chat-");
  core = startWebChatCore(root, hc!);
  linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
});

test.afterEach(async () => {
  for (const page of pages.splice(0)) await page.context().close();
  // Without a Space an agent has a page of its own with Chat, not a peek over the panes.
  await writeSpaces(core.socketPath, []);
});

test.afterAll(async () => {
  await cleanUp(
    () => linked?.dispose(),
    () => core?.stop(),
  );
  rmSync(root, { recursive: true, force: true });
});

const field = (page: Page) => page.getByRole("textbox", { name: "Message Claude Code" });
const conversation = (page: Page) => page.getByRole("region", { name: "Conversation" });

async function openChat(
  browser: Browser,
  agent: WebChatAgent,
  prepare?: (page: Page) => Promise<void>,
) {
  const page = await (await browser.newContext()).newPage();
  pages.push(page);
  await prepare?.(page);
  await linked.signIn(page);
  await page.goto(linked.remoteHref);
  await openTerminal(page, agent.address);
  await page.getByRole("tab", { name: "Chat" }).click();
  await expect(field(page)).toBeFocused();
  return page;
}

test("shows the history, follows the reply, and is complete after a reload", async ({
  browser,
}) => {
  const agent = core.agent([
    userRecord("u1", "Which shortcuts are wrong?"),
    agentRecord("a1", { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls docs" } }),
    toolResultRecord("r1", "t1", "keymap.md"),
    agentRecord(
      "a2",
      "Two of **46**.\n\n```ts\nexport const secretMarker = 1;\n```\n\n| Action | Now |\n| --- | --- |\n| Split | D |",
    ),
  ]);
  const logged: string[] = [];
  const requested: string[] = [];
  const page = await openChat(browser, agent, async (opened) => {
    opened.on("console", (message) => logged.push(message.text()));
    opened.on("request", (request) => requested.push(request.url()));
  });
  const thread = conversation(page);
  await expect(thread.getByText("Which shortcuts are wrong?")).toBeVisible();
  await expect(thread.getByRole("table")).toBeVisible();
  await expect(thread.locator("pre")).toContainText("export const secretMarker = 1;");
  await thread.getByRole("button", { name: /Ran ls docs/ }).click();
  await expect(thread.getByRole("region", { name: "Command output" })).toContainText("keymap.md");

  agent.report("working");
  await expect(page.getByRole("button", { name: /^Stop/ })).toBeVisible();
  agent.append(agentRecord("a3", "The reply so far."));
  await expect(thread.getByText("The reply so far.")).toBeVisible();

  // Shown again after a reload, in Chat, while the reply still goes on.
  await page.reload();
  await expect(page.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");
  await expect(thread.getByText("Which shortcuts are wrong?")).toBeVisible();
  await expect(thread.getByText("The reply so far.")).toBeVisible();
  agent.append(agentRecord("a4", "And its end."));
  await expect(thread.getByText("And its end.")).toBeVisible();
  agent.report("idle");
  await expect(page.getByRole("button", { name: /^Stop/ })).toHaveCount(0);

  await field(page).fill("draftMarker");
  const stored = await storedText(page);
  expect(stored).toContain("sigo:chat-views:v1:");
  for (const text of ["shortcuts are wrong", "secretMarker", "reply so far", "draftMarker"]) {
    expect(stored, "browser storage").not.toContain(text);
    expect(logged.join("\n"), "console").not.toContain(text);
    expect(decodeURIComponent(requested.join("\n")), "URLs").not.toContain(text);
  }
});

test("Chat opens in a tab of a Space and keeps its text while another tab is in front", async ({
  browser,
}) => {
  const agent = core.agent([userRecord("u1", "Asked in a tab."), agentRecord("a1", "Answered.")]);
  const other = core.agent([]);
  await writeSpaces(core.socketPath, [space("work", agent.address, other.address)]);
  const page = await (await browser.newContext()).newPage();
  pages.push(page);
  await linked.signIn(page);
  await page.goto(linked.remoteHref);
  await sidebarOf(page)
    .locator('[data-slot="space-row"][data-space-id="work"]')
    .click({ timeout: 20_000 });
  const strip = page.getByRole("tablist", { name: "Tabs of work" });
  await expect(strip.getByRole("tab")).toHaveCount(2);
  await page.getByRole("tab", { name: "Chat" }).click();
  await expect(conversation(page).getByText("Answered.")).toBeVisible();
  await field(page).fill("half a message");

  await strip.getByRole("tab").nth(1).click();
  await expect(conversation(page)).toHaveCount(0);
  await strip.getByRole("tab").nth(0).click();
  await expect(conversation(page).getByText("Answered.")).toBeVisible();
  await expect(field(page)).toHaveValue("half a message");

  // The keys of the workbench also work from the message field.
  await field(page).focus();
  const tabKey = process.platform === "darwin" ? "Meta+Alt" : "Control+Shift";
  await page.keyboard.press(`${tabKey}+Digit2`);
  await expect(conversation(page)).toHaveCount(0);
  await page.keyboard.press(`${tabKey}+Digit1`);
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("half a message");
});

test.describe("across a lost connection", () => {
  async function openThroughProxy(browser: Browser, agent: WebChatAgent) {
    const relay = await shapeSecureInboxRelay(linked.site.service.relayOrigin, 0);
    const page = await openChat(browser, agent, (opened) =>
      useRelayProxy(opened, linked.site.service.origin, relay),
    );
    await expect(conversation(page).getByText("Ready.")).toBeVisible();
    return { page, relay };
  }

  test("a message that arrived before its receipt was lost is not sent again", async ({
    browser,
  }) => {
    const agent = core.agent([agentRecord("a1", "Ready.")]);
    const { page, relay } = await openThroughProxy(browser, agent);
    try {
      relay.loseReplies();
      await field(page).fill("ship it once");
      await field(page).press("Enter");
      await expect.poll(() => agent.messages()).toEqual(["ship it once"]);
      relay.drop();
      relay.restore();
      // The reopened transcript shows it, so it leaves the field and nothing asks to check.
      await expect(conversation(page).getByText("ship it once")).toBeVisible({ timeout: 40_000 });
      await expect(conversation(page).getByText("ship it once")).toHaveCount(1);
      await page.waitForTimeout(4_000);
      await expect(page.getByRole("alert")).toHaveCount(0);
      await expect(field(page)).toHaveValue("");
      expect(agent.messages()).toEqual(["ship it once"]);
    } finally {
      await relay.close();
    }
  });

  test("a command that arrived is found by its command record", async ({ browser }) => {
    const agent = core.agent([agentRecord("a1", "Ready.")]);
    const { page, relay } = await openThroughProxy(browser, agent);
    try {
      await field(page).fill("/compact");
      await expect(page.getByRole("option", { name: /compact/ })).toBeVisible();
      relay.loseReplies();
      await field(page).press("Enter");
      await expect.poll(() => agent.messages()).toEqual(["/compact"]);
      relay.drop();
      relay.restore();
      await expect(conversation(page).getByText("/compact")).toBeVisible({ timeout: 40_000 });
      await page.waitForTimeout(4_000);
      await expect(page.getByRole("alert")).toHaveCount(0);
      await expect(field(page)).toHaveValue("");
      expect(agent.messages()).toEqual(["/compact"]);
    } finally {
      await relay.close();
    }
  });

  test("a message in the agent's queue is not reported as lost while the agent works", async ({
    browser,
  }) => {
    const agent = core.agent([agentRecord("a1", "Ready.")]);
    const { page, relay } = await openThroughProxy(browser, agent);
    try {
      agent.report("working:busy");
      await expect(page.getByRole("button", { name: /^Stop/ })).toBeVisible();
      relay.loseReplies();
      await field(page).fill("then test it");
      await field(page).press("Enter");
      await expect.poll(() => agent.messages()).toEqual(["then test it"]);
      relay.drop();
      const notice = page.getByRole("alert");
      await expect(notice).toContainText("Checking that your message arrived");
      relay.restore();
      agent.append(agentRecord("a2", "Still at it."));
      await expect(conversation(page).getByText("Still at it.")).toBeVisible({ timeout: 40_000 });
      // Longer than an idle agent has to record it.
      await page.waitForTimeout(5_000);
      await expect(notice).toContainText("Checking that your message arrived");
      await expect(field(page)).toHaveValue("");

      agent.append(queuedRecord("q1", "then test it"));
      await expect(notice).toHaveCount(0);
      await expect(conversation(page).getByText("then test it")).toHaveCount(1);
      expect(agent.messages()).toEqual(["then test it"]);
    } finally {
      await relay.close();
    }
  });

  test("a message that never arrived comes back to the field, and goes out only when sent again", async ({
    browser,
  }) => {
    const agent = core.agent([agentRecord("a1", "Ready.")]);
    const { page, relay } = await openThroughProxy(browser, agent);
    try {
      // What was read stays on screen all the while.
      await conversation(page).evaluate((element) => {
        const seen = { gone: false };
        Object.assign(window, { seen });
        new MutationObserver(() => {
          seen.gone ||= !document.body.textContent.includes("Ready.");
        }).observe(element.ownerDocument.body, { childList: true, subtree: true });
      });
      relay.holdAck();
      await field(page).fill("lost on the way");
      await field(page).press("Enter");
      await expect(field(page)).toHaveValue("");
      relay.drop();
      relay.restore();
      await expect(page.getByRole("alert")).toContainText("Your message may not have arrived", {
        timeout: 40_000,
      });
      await expect(field(page)).toHaveValue("lost on the way");
      expect(await page.evaluate(() => Reflect.get(window, "seen"))).toEqual({ gone: false });
      expect(agent.messages()).toEqual([]);

      await field(page).press("Enter");
      await expect.poll(() => agent.messages()).toEqual(["lost on the way"]);
      await expect(page.getByRole("alert")).toHaveCount(0);
      await expect(conversation(page).getByText("lost on the way")).toHaveCount(1);
    } finally {
      await relay.close();
    }
  });
});

test("answers a permission request and a question with options, once each", async ({ browser }) => {
  const agent = core.agent([userRecord("u1", "Clean up"), agentRecord("a1", "Looking.")]);
  const page = await openChat(browser, agent);
  await expect(conversation(page).getByText("Looking.")).toBeVisible();

  const message = (text: string) => Buffer.from(text).toString("base64");
  agent.report(`blocked:kind=permission:msg=${message("Remove the build folder?")}`);
  await expect(page.getByText("Remove the build folder?", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Send key 1" }).click();
  await expect.poll(() => agent.answers()).toEqual(["1"]);
  await expect(page.getByText("Remove the build folder?", { exact: true })).toHaveCount(0);

  agent.append(
    agentRecord("ask1", {
      type: "tool_use",
      id: "ask",
      name: "AskUserQuestion",
      input: {
        questions: [
          {
            question: "Which branch?",
            header: "Branch",
            multiSelect: false,
            options: [
              { label: "main", description: "The trunk" },
              { label: "release", description: "The next version" },
            ],
          },
        ],
      },
    }),
  );
  agent.report(`blocked:kind=question:msg=${message("Which branch?")}`);
  await page.getByRole("button", { name: /release/ }).click();
  await expect.poll(() => agent.answers()).toEqual(["1", "2"]);
  await expect(page.getByRole("button", { name: /release/ })).toHaveCount(0);
});

/** A valid PNG of exactly `size` bytes: one pixel, and a private chunk that fills the rest. */
function png(size: number): Buffer {
  const pixel = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  const end = pixel.length - 12;
  const filler = Buffer.alloc(size - pixel.length, 7);
  filler.writeUInt32BE(filler.length - 12, 0);
  filler.write("fiLl", 4, "ascii");
  filler.writeUInt32BE(crc32(filler.subarray(4, -4)), filler.length - 4);
  return Buffer.concat([pixel.subarray(0, end), filler, pixel.subarray(end)]);
}

test("attaches images up to 8 MiB, and says why one was not attached", async ({ browser }) => {
  const agent = core.agent([agentRecord("a1", "Ready.")]);
  const page = await openChat(browser, agent);
  await expect(conversation(page).getByText("Ready.")).toBeVisible();
  const picker = page.locator('input[type="file"]');
  const attached = page.getByRole("group", { name: /image.* attached/ });

  await picker.setInputFiles({ name: "big.png", mimeType: "image/png", buffer: png(8 << 20) });
  await field(page).fill("what is wrong here?");
  await field(page).press("Enter");
  await expect.poll(() => agent.messages(), { timeout: 60_000 }).toHaveLength(1);
  expect(agent.messages()[0]).toMatch(/\.png\S* what is wrong here\?$/s);

  await picker.setInputFiles({
    name: "huge.png",
    mimeType: "image/png",
    buffer: png((8 << 20) + 1),
  });
  await field(page).fill("keep this text");
  await expect(page.getByRole("alert")).toContainText("up to 8 MiB");
  await expect(attached).toHaveCount(0);
  await expect(field(page)).toHaveValue("keep this text");
  expect(agent.messages()).toHaveLength(1);
});

test("leaving Chat while an image uploads keeps the message and the image, and sends neither", async ({
  browser,
}) => {
  const agent = core.agent([agentRecord("a1", "Ready.")]);
  const page = await openChat(browser, agent);
  await expect(conversation(page).getByText("Ready.")).toBeVisible();
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: "big.png", mimeType: "image/png", buffer: png(8 << 20) });
  await field(page).fill("compare this");
  // In one step, so that the upload cannot end first.
  await page.evaluate(() => {
    const chat = document.querySelector("[data-slot=chat-thread]")!;
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    chat.querySelector("textarea")!.dispatchEvent(enter);
    const terminal = [...document.querySelectorAll<HTMLElement>("[role=tab]")].find(
      (tab) => tab.textContent === "Terminal",
    );
    terminal!.click();
  });
  await expect(field(page)).toHaveCount(0);
  await page.waitForTimeout(2_000);
  expect(agent.messages()).toEqual([]);

  await page.getByRole("tab", { name: "Chat" }).click();
  await expect(page.getByRole("alert")).toContainText("Your message was not sent");
  await expect(field(page)).toHaveValue("compare this");
  await expect(page.getByRole("group", { name: "1 image attached" })).toBeVisible();
  await field(page).press("Enter");
  await expect.poll(() => agent.messages(), { timeout: 60_000 }).toHaveLength(1);
  expect(agent.messages()[0]).toMatch(/\.png\S* compare this$/s);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("Enter that ends an input method's composition does not send", async ({ browser }) => {
  const agent = core.agent([agentRecord("a1", "Ready.")]);
  const page = await openChat(browser, agent);
  await expect(conversation(page).getByText("Ready.")).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", {
    text: "\u4f60\u597d",
    selectionStart: 2,
    selectionEnd: 2,
  });
  // Chrome reports a key that the input method takes as 229.
  await cdp.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: "Process",
    code: "Enter",
    windowsVirtualKeyCode: 229,
  });
  await cdp.send("Input.insertText", { text: "\u4f60\u597d" });
  await expect(field(page)).toHaveValue("\u4f60\u597d");
  await page.waitForTimeout(500);
  expect(agent.messages()).toEqual([]);

  await field(page).press("Enter");
  await expect.poll(() => agent.messages()).toEqual(["\u4f60\u597d"]);
});

test("a long conversation scrolls smoothly and keeps the reading position", async ({ browser }) => {
  const block = "```ts\nexport const value = 1;\nexport const other = 2;\n```";
  const agent = core.agent(
    Array.from({ length: 1_000 }, (_, at) => [
      userRecord(`u${at}`, `Question ${at}`),
      agentRecord(`a${at}`, `Answer ${at}, in **some** detail.\n\n${block}`),
    ]).flat(),
  );
  const page = await openChat(browser, agent);
  const thread = conversation(page);
  await expect(thread.getByText("Question 999", { exact: true })).toBeVisible();

  // Read back page by page to the first message.
  for (let at = 0; at < 60; at += 1) {
    if (await thread.getByText("Question 0", { exact: true }).count()) break;
    const before = await thread.evaluate((element) => {
      element.scrollTop = 0;
      return element.scrollHeight;
    });
    await expect
      .poll(() => thread.evaluate((element) => element.scrollHeight))
      .toBeGreaterThan(before);
  }
  await expect(thread.getByText("Question 0", { exact: true })).toHaveCount(1);

  await thread.evaluate((element) => {
    element.scrollTop = element.scrollHeight / 2;
  });
  await page.waitForTimeout(500);
  const position = () =>
    thread.evaluate((element) => {
      const top = element.getBoundingClientRect().top;
      const first = [...element.querySelectorAll("p")].find(
        (text) => text.getBoundingClientRect().top >= top,
      );
      return { text: first?.textContent, at: first?.getBoundingClientRect().top };
    });
  const reading = await position();
  agent.append(agentRecord("late", `A late answer.\n\n${block}`));
  await expect(page.getByRole("button", { name: "1 new message" })).toBeVisible();
  expect(await position()).toEqual(reading);

  const frames = await thread.evaluate(async (element) => {
    const gaps: number[] = [];
    let last = performance.now();
    for (let step = 0; step < 120; step += 1) {
      element.scrollTop += 400;
      await new Promise(requestAnimationFrame);
      const now = performance.now();
      gaps.push(now - last);
      last = now;
    }
    gaps.sort((a, b) => a - b);
    return { median: gaps[60], p95: gaps[114], longest: gaps.at(-1) };
  });
  const typed = await page.evaluate(async () => {
    const input = document.querySelector<HTMLTextAreaElement>("[data-slot=chat-thread] textarea")!;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    const costs: number[] = [];
    for (let at = 0; at < 20; at += 1) {
      const start = performance.now();
      set.call(input, "x".repeat(at + 1));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise(requestAnimationFrame);
      costs.push(performance.now() - start);
    }
    return costs.toSorted((a, b) => a - b).at(-2);
  });
  test
    .info()
    .annotations.push({ type: "frames", description: JSON.stringify({ ...frames, typed }) });
  console.log("long conversation", { ...frames, typed });
  // A hang guard for shared machines, not a performance budget.
  expect(frames.p95).toBeLessThan(200);

  await page.getByRole("button", { name: "1 new message" }).click();
  await expect(thread.getByText("A late answer.")).toBeInViewport();
});

// Last: it ends the session that the other tests share.
test("signing out forgets which terminals show Chat", async ({ browser }) => {
  const agent = core.agent([agentRecord("a1", "Ready.")]);
  const page = await openChat(browser, agent);
  await expect.poll(() => storedText(page)).toContain("sigo:chat-views:v1:");
  await signOutFromSidebar(page);
  await expect.poll(() => storedText(page)).not.toContain("sigo:chat-views:v1:");
});

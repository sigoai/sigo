import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";
import { startScriptedForeman } from "./scripted-foreman-fixture.ts";

// What the Runtime does with each kind of request is in crates/sigo-bots/tests/requests_hc.rs and
// crates/sigo/tests/integration/foreman_requests.rs. Here a person answers a real agent terminal from a browser.

const hc = process.env.SIGO_TEST_HC;
const ARRIVES = { timeout: 30_000 };

async function capture(page: Page, name: string) {
  if (process.env.SIGO_BOTS_CAPTURE_DIR)
    await page.screenshot({ path: join(process.env.SIGO_BOTS_CAPTURE_DIR, `${name}.png`) });
}

test("the owner corrects an answer of the Bot, answers its agent and approves a guardrail", async ({
  browser,
}) => {
  test.skip(!hc, "Needs a real herdr-core (SIGO_TEST_HC).");
  if (!hc) return;
  test.setTimeout(180_000);
  // Short, because the path of a Unix socket is limited.
  const root = mkdtempSync("/tmp/sigo-asks-");
  const foreman = startScriptedForeman(hc, root);
  const contexts = [await browser.newContext(), await browser.newContext()] as const;
  let env: BrowserBotEnvironment | undefined;
  try {
    env = await startBrowserBotEnvironment({
      browser,
      root,
      coreSocket: foreman.coreSocket,
      env: foreman.env,
    });
    const owner = await env.owner();
    const detected = await owner("/api/models/cli/detect", {});
    expect(detected.ok).toBe(true);
    const created = await owner(BOT_API_PATHS.create, {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 1, tone: 1 },
      agentDriver: "claude-code",
    });
    const { bot } = z.object({ bot: z.object({ id: z.string() }) }).parse(await created.json());

    const agent = foreman.nextAgent([
      { do: "ask", question: "Which font?", options: [option("Inter"), option("Georgia")] },
      { do: "quiet" },
      { do: "ask", question: "Which color?", options: [option("Red"), option("Blue")] },
      { do: "permission", command: LONG_PUSH, description: "Publish the page" },
      { do: "stop" },
    ]);
    foreman.brainReplies("the login page", [
      {
        do: "call",
        tool: "bot_create_task",
        arguments: { title: "Fix the login page", repository: foreman.repository("app") },
      },
      { do: "say", text: "On it." },
    ]);
    foreman.brainReplies("Which font?", [
      {
        do: "call",
        tool: "bot_answer_request",
        arguments: {
          taskId: { copy: String.raw`on Task (\S+) waits for an answer` },
          requestId: { copy: String.raw`for the request ID (\S+)\.` },
          option: 2,
          reason: "The Task names this font.",
        },
      },
      { do: "say", text: "Decided." },
    ]);
    const sent = await owner(BOT_API_PATHS.message, {
      botId: bot.id,
      conversationId: bot.id,
      operationId: "fix-the-login-page",
      text: "Fix the login page",
    });
    expect(sent.status).toBe(200);

    const [chat, elsewhere] = [await contexts[0].newPage(), await contexts[1].newPage()];
    await env.signIn(chat);
    await env.signIn(elsewhere);
    await chat.goto(env.botHref(bot.id), { waitUntil: "domcontentloaded" });
    await elsewhere.goto(env.href, { waitUntil: "domcontentloaded" });
    const needsYou = elsewhere.getByRole("region", { name: "Needs you" });
    const row = needsYou.getByRole("button", { name: /Fix the login page/ });

    // The Bot answered this one, so it waits for nobody.
    // It is told on the page of the Task, and the conversation says nothing of it.
    const answers = chat.getByRole("region", { name: "Answers of Iris" });
    await chat.getByRole("button", { name: /^Fix the login page/ }).click(ARRIVES);
    await expect(answers).toContainText("Which font?", ARRIVES);
    await expect(answers).toContainText("Georgia");
    await expect(answers).toContainText("The Task names this font.");
    await expect(chat.getByText("Decided.")).toHaveCount(0);
    await capture(chat, "bot-agent-requests-task");
    await expect.poll(() => agent.events("quiet").length, ARRIVES).toBe(1);
    await expect(row).toBeHidden();

    const policy = { botId: bot.id, autonomyLevel: "ask_everything" };
    expect((await owner(BOT_API_PATHS.updatePolicy, policy)).status).toBe(200);
    agent.wake();
    const question = chat.getByRole("region", { name: "Question: Which color?" });
    await expect(question.getByRole("button", { name: "Blue" })).toBeEnabled(ARRIVES);
    await expect(row).toBeVisible(ARRIVES);
    await capture(chat, "bot-agent-requests-question");
    await question.getByRole("button", { name: "Blue" }).click();
    await expect.poll(() => agent.events("answered").at(-1)?.label, ARRIVES).toBe("Blue");

    const guardrail = chat.getByRole("region", { name: /^Guardrail:/ });
    await expect(guardrail).toContainText("git push origin main", ARRIVES);
    // From elsewhere the row leads to the same card.
    await row.click(ARRIVES);
    const there = elsewhere.getByRole("region", { name: /^Guardrail:/ });
    await expect(there).toContainText("git push origin main", ARRIVES);
    // The command is longer than the window: its answers and the message field stay on the screen, in both places.
    const approve = guardrail.getByRole("button", { name: "Approve" });
    for (const card of [guardrail, there]) {
      await expect(card.getByRole("button", { name: "Approve" })).toBeInViewport({ ratio: 1 });
      await expect(card.getByRole("button", { name: "Decline" })).toBeInViewport({ ratio: 1 });
      await expect(card.getByRole("button", { name: "Approve" })).toBeDisabled();
    }
    await expect(chat.getByRole("main").getByLabel("Message Iris")).toBeInViewport({ ratio: 1 });
    await capture(chat, "bot-agent-requests-guardrail");
    await capture(elsewhere, "bot-agent-requests-guardrail-elsewhere");
    await chat.setViewportSize({ width: 1280, height: 420 });
    await expect(approve).toBeInViewport({ ratio: 1 });
    await expect(approve).toBeDisabled();
    await capture(chat, "bot-agent-requests-guardrail-low");
    await guardrail.getByRole("group", { name: "Request" }).hover();
    await chat.mouse.wheel(0, 100);
    await expect(approve).toBeDisabled();
    await guardrail.getByRole("button", { name: /more lines$/ }).click();
    await expect(approve).toBeEnabled();
    await approve.click();
    await expect.poll(() => agent.events("answered").at(-1)?.kind, ARRIVES).toBe("permission");
    expect(agent.events("answered").at(-1)?.label).toBe("Yes");
    await expect(there).toBeHidden(ARRIVES);
    await expect(row).toBeHidden(ARRIVES);

    // The answer of the Bot can still be corrected, and the agent reads the correction as a message.
    await answers.getByRole("button", { name: "Correct the answer to: Which font?" }).click();
    await answers.getByRole("textbox").fill("Use Inter after all.");
    await answers.getByRole("button", { name: "Send" }).click();
    await expect
      .poll(() => String(agent.events("message").at(-1)?.text), ARRIVES)
      .toContain("Use Inter after all.");
    await expect(answers).toContainText("Use Inter after all.");
    await capture(chat, "bot-agent-requests-corrected");
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    await env?.dispose();
    foreman.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

const LONG_PUSH = [
  "git push origin main",
  ...Array.from({ length: 80 }, (_, line) => `echo "published part ${line + 1}"`),
].join("\n");

function option(label: string) {
  return { label, description: "" };
}

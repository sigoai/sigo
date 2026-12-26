import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { cleanUp, layoutRpc, startCore } from "./core-fixture.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";

// Lending a terminal from a row of `Agents` over the Relay (ADR-0104), with a real core, a real Host
// daemon and the fake Claude Code of the Rust test bench. The Bot has no model here, so its agent gets
// the plain words. What a Bot with a model writes and answers is in
// crates/sigo-bots/tests/lending_hc.rs and crates/sigo/tests/integration/foreman_daemon.rs.

const hc = process.env.SIGO_TEST_HC;
test.skip(!hc, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");

const FAKES = resolve(import.meta.dirname, "../../crates/sigo-bots/tests/test_bench/fakes.py");
const eventSchema = z.looseObject({ event: z.string(), text: z.string().optional() });

/** What the fake agent saw. */
function events(root: string) {
  const log = join(root, "agent/0000.jsonl");
  const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n") : [];
  return lines.filter(Boolean).map((line) => eventSchema.parse(JSON.parse(line)));
}

test("a person lends a running agent from its row and takes it back", async ({ browser }) => {
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/hb-lend-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let env: BrowserBotEnvironment | undefined;
  const context = await browser.newContext();
  try {
    core = await startCore(join(root, "core"), "lend-probe");
    env = await startBrowserBotEnvironment({ browser, root, coreSocket: core.socketPath });

    const claude = join(root, "bin/claude");
    const folder = join(root, "app");
    for (const name of ["bin", "agent", "app"]) mkdirSync(join(root, name));
    copyFileSync(FAKES, claude);
    chmodSync(claude, 0o755);
    writeFileSync(join(root, "agent/0000.json"), JSON.stringify([{ do: "stop" }, { do: "stop" }]));
    // The Host daemon looks for conversations in its own home.
    const program = ["env", `HOME=${root}`, claude, "Test every browser"];
    const run = ["--json", "run", "--bg", "--no-parent", "--cwd", folder, "--", ...program];
    const started = execFileSync(hc!, run, {
      env: { PATH: process.env.PATH, HOME: root, HC_SOCKET: core.socketPath },
      encoding: "utf8",
    });
    const { address } = z.object({ address: z.string() }).parse(JSON.parse(started));
    // `Agents` lists the terminals of Spaces.
    const { version } = (await layoutRpc(core.socketPath, "doc.get")).result as { version: number };
    const pane = { id: "app-pane", type: "block", content: { terminal: address } };
    const tabs = [{ id: "app-tab", name: "app", root: pane }];
    await layoutRpc(core.socketPath, "doc.set", {
      version,
      value: { spaces: [{ id: "app", name: "app", tabs }] },
    });
    await expect.poll(() => events(root).map(({ event }) => event)).toContain("stopped");

    const page = await context.newPage();
    await env.signIn(page);
    await page.goto(env.href, { waitUntil: "domcontentloaded" });
    const row = page.locator(`[data-slot="inbox-row"][data-terminal-id="${address}"]`);
    const dialog = page.getByRole("dialog");
    const choose = async (item: string) => {
      await row.click({ button: "right", timeout: 20_000 });
      await page.getByRole("menuitem", { name: item }).click();
    };

    // No Bot is here yet. The dialog says so and names the next step.
    await choose("Lend to a Bot…");
    await expect(dialog).toContainText("Create one there, then lend this terminal to it.");
    await expect(dialog.getByRole("button", { name: "New Bot…" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    const owner = await env.owner();
    await owner(BOT_API_PATHS.create, {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 1, tone: 1 },
    });
    await choose("Lend to a Bot…");
    await expect(dialog).toContainText(
      "Iris answers this agent for you. The agent keeps your access; Sigo does not sandbox it.",
    );
    await expect(dialog).toContainText("Iris has no working model right now");
    expect(events(root).filter(({ event }) => event === "message")).toEqual([]);
    await dialog.getByRole("button", { name: /^Lend/ }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    // The Bot judges the turns of the agent now, so its row rests in the closed `Idle` group.
    await page.getByRole("button", { name: /^Idle/ }).click({ timeout: 15_000 });
    await expect(row.locator('[data-slot="loan-mark"]')).toBeVisible({ timeout: 15_000 });
    const told = () => events(root).filter(({ event }) => event === "message");
    await expect.poll(() => told().length, { timeout: 15_000 }).toBe(1);
    expect(told()[0]?.text).toContain("Finish what you were asked to do in this conversation.");

    await choose("Take back");
    await expect(row.locator('[data-slot="loan-mark"]')).toBeHidden({ timeout: 15_000 });
    // The agent runs on, and a person still reaches it.
    execFileSync(hc!, ["send", address, "Go on"], {
      env: { PATH: process.env.PATH, HOME: root, HC_SOCKET: core.socketPath },
    });
    await expect.poll(() => told().at(-1)?.text).toBe("Go on");

    // Nothing can be lent while the computer is away. The dialog that is open then says so, and the row
    // takes no more actions.
    await choose("Lend to a Bot…");
    await env.linked.hostDaemon.stop();
    await expect(dialog).toContainText("Computer offline", { timeout: 30_000 });
    await expect(dialog.getByRole("button", { name: "Lend", exact: true })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  } finally {
    await context.close();
    await cleanUp(
      () => env?.dispose(),
      () => core?.stop(),
    );
    rmSync(root, { recursive: true, force: true });
  }
});

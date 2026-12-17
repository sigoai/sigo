import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  explainerVersionSchema,
  followUpListSchema,
  followUpResponderProbeResponseSchema,
} from "../../contexts/explainers/src/contract.ts";
import {
  FollowUpResponderKind,
  SourceComparisonService,
} from "../../packages/daemon-protocol/src/index.ts";
import { signInAs, startAccountWebHost } from "./account-fixture.ts";
import { coreRpc } from "./core-fixture.ts";
import { createDevice } from "./environment-client.ts";
import {
  approvePublicationConsent,
  initFixtureRepo,
  PAGE_HTML,
  saveThemedShots,
  signAndSendFollowUp,
  writeClaudeFixture,
  writeCodexFixture,
} from "./explainer-original-fixture.ts";
import { fixtureSecureChannel, withComputers } from "./remote-computer-fixture.ts";

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

test("Claude Code delivers to original conversation without interrupting or wiping human typing, projects Needs you and Done in Inbox with deep-link, and falls back to New agent after session switch", async ({
  page,
}) => {
  const fixtureHost = process.env.SIGO_TEST_DELIVERY_HOST;
  test.skip(
    !process.env.SIGO_TEST_HC || !fixtureHost,
    "Requires an isolated real herdr-core and the Rust explainer_delivery_fixture example.",
  );
  test.setTimeout(240_000);
  const web = startAccountWebHost();
  try {
    const webOrigin = await web.ready;
    await withComputers(
      async (fixture) => {
        const { service, account, id: environmentId, to, destinationSocket } = fixture;
        const stateDir = String(to.SIGO_STATE_DIR);
        const temp = realpathSync(String(to.HOME));
        const repo = join(temp, "claude-repo");
        const bin = join(temp, "fixture-bin");
        const claudeHome = join(temp, "claude-home");
        initFixtureRepo(repo, to);
        mkdirSync(bin, { recursive: true });
        mkdirSync(join(claudeHome, "sessions"), { recursive: true });
        mkdirSync(join(claudeHome, "projects", "demo"), { recursive: true });

        const token = fixture.clientEnv(to).SIGO_TOKEN;
        if (!token) throw new Error("Fixture Account token missing");
        const credentialInput =
          JSON.stringify({
            service: service.origin.origin,
            account: account.accountId,
            bearer: token,
          }) + "\n";

        const host = {
          ...to,
          PATH: `${bin}:${to.PATH}`,
          SIGO_CLAUDE_HOME: claudeHome,
        };
        await fixture.restartDestination(host, fixtureHost, credentialInput);

        const device = await createDevice();
        const trusted = await fixtureSecureChannel(service, account, environmentId, device, true);
        const initialPage = join(temp, "original.html");
        writeFileSync(initialPage, PAGE_HTML);

        const session1 = crypto.randomUUID();
        const session2 = crypto.randomUUID();
        const claudeBin = join(bin, "claude");
        writeClaudeFixture({
          binPath: claudeBin,
          temp,
          stateDir,
          claudeHome,
          repo,
          serviceOrigin: service.origin.origin,
          initialPage,
          session1,
          session2,
        });

        try {
          const launch = await coreRpc(destinationSocket, "terminal.run", {
            argv: [claudeBin, "interactive"],
            cwd: repo,
            no_parent: true,
          });
          expect(launch?.error).toBeUndefined();
          const originalAddress = z.object({ address: z.string() }).parse(launch?.result).address;
          await expect
            .poll(() => existsSync(join(temp, "claude-ready")), { timeout: 20_000 })
            .toBe(true);
          await approvePublicationConsent(stateDir, await fixture.destinationOrigin());

          const auth = { Authorization: `Bearer ${account.sessionToken}` };
          const summaries = z.object({
            items: z.array(z.object({ id: z.uuid(), version: z.number() })),
          });
          const getSummaries = async () =>
            summaries.parse(await (await service.fetch("/v1/explainers", { headers: auth })).json())
              .items;
          await expect.poll(async () => (await getSummaries()).length, { timeout: 25_000 }).toBe(1);
          const explainerId = (await getSummaries())[0]!.id;
          const versionBody = explainerVersionSchema.parse(
            await (
              await service.fetch(`/v1/explainers/${explainerId}/versions/1`, { headers: auth })
            ).json(),
          );
          expect(versionBody.origin?.conversation).toEqual({ agent: "claude-code", id: session1 });
          const coreId = versionBody.origin?.terminal?.coreId;
          expect(coreId).toBeTruthy();
          expect(versionBody.origin?.terminal?.address).toBe(originalAddress);

          const probe = async () => {
            const res = await trusted.rpc.unary(
              SourceComparisonService.method.probeFollowUpResponder,
              {
                operationId: crypto.randomUUID(),
                coreId: coreId!,
                terminalAddress: originalAddress,
                agent: "claude-code",
                conversationId: session1,
              },
            );
            return followUpResponderProbeResponseSchema.parse({
              responder:
                res.responder === FollowUpResponderKind.ORIGINAL_CONVERSATION
                  ? "original-conversation"
                  : "new-agent",
              busy: res.busy,
            });
          };
          await expect.poll(probe, { timeout: 15_000 }).toEqual({
            responder: "original-conversation",
            busy: false,
          });

          const catalog = new URL("/", webOrigin);
          catalog.searchParams.set("service", service.origin.origin);
          await signInAs(page, service, fixture.browserAccountSession);
          await page.goto(catalog.href);
          await page.locator(`a[href^="/computers/${environmentId}"]`).first().click();
          await expect(page.getByRole("button", { name: /^Inbox/ })).toBeVisible({
            timeout: 30_000,
          });
          await expect(page.getByText("Loading Inbox…")).toHaveCount(0, { timeout: 30_000 });

          const explainerUrl = new URL(`/computers/${environmentId}`, webOrigin);
          explainerUrl.searchParams.set("service", service.origin.origin);
          explainerUrl.searchParams.set("explainers", explainerId);
          await page.goto(explainerUrl.href);
          const content = page.frameLocator('iframe[title="Explainer content"]');
          await content.locator("strong").dblclick();
          await page.getByRole("button", { name: "Ask", exact: true }).click();
          const composer = page.getByRole("dialog", { name: "Ask a follow-up" });
          const picker = composer.getByRole("combobox", { name: "Answering computer" });
          await expect
            .poll(
              () =>
                picker.evaluate((el: HTMLSelectElement) =>
                  el.selectedOptions[0]?.textContent?.trim(),
                ),
              { timeout: 15_000 },
            )
            .toBe("Claude, original conversation");
          await page.keyboard.press("Escape");

          // 1. Working turn: follow-up waits without interrupting.
          writeFileSync(join(temp, "set-working"), "1");
          await expect
            .poll(() => existsSync(join(temp, "set-working.ack")), { timeout: 10_000 })
            .toBe(true);
          await expect.poll(probe, { timeout: 10_000 }).toEqual({
            responder: "original-conversation",
            busy: true,
          });

          const listUrl = `/v1/explainers/${explainerId}/follow-ups`;
          const readFollowUps = async () =>
            followUpListSchema.parse(await (await service.fetch(listUrl, { headers: auth })).json())
              .items;

          const followUp1 = crypto.randomUUID();
          expect(
            (
              await signAndSendFollowUp({
                service,
                accountId: account.accountId,
                sessionToken: account.sessionToken,
                device,
                explainerId,
                environmentId,
                followUpId: followUp1,
                revision: 1,
                question: "Explain the cursor guarantee?",
                mode: "enqueue",
                expectedResponder: "original-conversation",
              })
            ).status,
          ).toBe(201);

          await page.waitForTimeout(1500);
          expect(existsSync(join(temp, "claude-original-received.jsonl"))).toBe(false);

          // 2. Unsent human draft while state=done: still waits and never sends Ctrl+U.
          const typed = await coreRpc(destinationSocket, "terminal.keys", {
            terminal: originalAddress,
            keys: ["m", "y", "space", "d", "r", "a", "f", "t"],
          });
          expect(typed?.error).toBeUndefined();
          writeFileSync(join(temp, "set-done"), "1");
          await expect
            .poll(() => existsSync(join(temp, "set-done.ack")), { timeout: 10_000 })
            .toBe(true);
          await expect.poll(probe, { timeout: 10_000 }).toEqual({
            responder: "original-conversation",
            busy: true,
          });
          await page.waitForTimeout(1800);
          expect(existsSync(join(temp, "claude-original-received.jsonl"))).toBe(false);

          // 3. Human submits draft intact; then Follow-up #1 delivers to original Claude.
          const submitted = await coreRpc(destinationSocket, "terminal.keys", {
            terminal: originalAddress,
            keys: ["enter"],
          });
          expect(submitted?.error).toBeUndefined();
          const readReceived = () =>
            existsSync(join(temp, "claude-original-received.jsonl"))
              ? readFileSync(join(temp, "claude-original-received.jsonl"), "utf8")
                  .trim()
                  .split("\n")
                  .map((line) => z.string().parse(JSON.parse(line)))
              : [];
          await expect.poll(() => readReceived()[0], { timeout: 15_000 }).toBe("my draft");

          const getFollowUp = (id: string) =>
            readFollowUps().then((items) => items.find((item) => item.followUpId === id));
          await expect
            .poll(() => getFollowUp(followUp1), { timeout: 30_000 })
            .toMatchObject({
              status: "needs-you",
              responder: "original-conversation",
              answer: "Should I expand the page or answer in one sentence?",
              choices: ["Add a short section", "Just a sentence"],
            });

          // 4. Inbox Needs you row deep-links to focused followUp1 in Discussion.
          const workbenchUrl = new URL(`/computers/${environmentId}`, webOrigin);
          workbenchUrl.searchParams.set("service", service.origin.origin);
          await page.goto(workbenchUrl.href);
          const needsYouRow = page.locator(
            `[data-slot="inbox-explainer-follow-up"][data-follow-up-status="needs-you"][data-follow-up-id="${followUp1}"]`,
          );
          await expect(needsYouRow).toBeVisible({ timeout: 25_000 });
          await saveThemedShots(page, "inbox-needs-you");

          await needsYouRow.click();
          await expect(page).toHaveURL(
            new RegExp(
              `explainers=${explainerId}.*followUp=${followUp1}|followUp=${followUp1}.*explainers=${explainerId}`,
            ),
          );
          const focusedThread = page.locator(
            `[data-slot="follow-up-thread"][data-follow-up-id="${followUp1}"][data-focused="true"]`,
          );
          await expect(focusedThread).toBeVisible({ timeout: 20_000 });
          await expect(focusedThread.getByText("Original conversation")).toBeVisible();
          await expect(focusedThread.getByText("Needs you")).toBeVisible();
          await saveThemedShots(page, "discussion-needs-you");

          // 5. Clicking a choice button sends signed reply to the same original Claude terminal.
          await focusedThread.getByRole("button", { name: "Add a short section" }).click();
          await expect
            .poll(() => getFollowUp(followUp1), { timeout: 30_000 })
            .toMatchObject({
              status: "answered",
              revision: 2,
              responder: "original-conversation",
              answer: "Original Claude added the exact cursor guarantee.",
            });
          const answered1 = await getFollowUp(followUp1);
          expect(answered1?.turns).toHaveLength(1);
          expect(answered1?.turns?.[0]).toMatchObject({
            question: "Explain the cursor guarantee?",
            answer: "Should I expand the page or answer in one sentence?",
            responder: "original-conversation",
          });

          const doneRow1 = page.locator(
            `[data-slot="inbox-explainer-follow-up"][data-follow-up-status="answered"][data-follow-up-id="${followUp1}"]`,
          );
          await expect(doneRow1).toBeVisible({ timeout: 25_000 });
          await expect(doneRow1.getByText("Claude answered your follow-up")).toBeVisible();
          await expect(needsYouRow).toHaveCount(0);
          await saveThemedShots(page, "inbox-done");

          // 6. Session switch triggers clean fallback to New agent and truthful responder update.
          writeFileSync(join(temp, "switch-session"), "1");
          await expect
            .poll(() => existsSync(join(temp, "switch-session.ack")), { timeout: 10_000 })
            .toBe(true);
          await expect.poll(probe, { timeout: 10_000 }).toEqual({
            responder: "new-agent",
            busy: false,
          });
          const receivedBeforeSwitch = readReceived().length;

          const followUp2 = crypto.randomUUID();
          expect(
            (
              await signAndSendFollowUp({
                service,
                accountId: account.accountId,
                sessionToken: account.sessionToken,
                device,
                explainerId,
                environmentId,
                followUpId: followUp2,
                revision: 1,
                question: "Verify fallback after switching session.",
                mode: "enqueue",
                expectedResponder: "original-conversation",
              })
            ).status,
          ).toBe(201);

          await expect
            .poll(() => getFollowUp(followUp2), { timeout: 30_000 })
            .toMatchObject({
              status: "answered",
              responder: "new-agent",
              answer: "Fallback new Claude agent answered after session switch.",
            });
          expect(readReceived().length).toBe(receivedBeforeSwitch);
          expect(
            readFileSync(join(temp, "claude-new-agent-starts.jsonl"), "utf8")
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line)),
          ).toEqual(["Verify fallback after switching session."]);

          const doneRow2 = page.locator(
            `[data-slot="inbox-explainer-follow-up"][data-follow-up-status="answered"][data-follow-up-id="${followUp2}"]`,
          );
          await expect(doneRow2).toBeVisible({ timeout: 25_000 });
          await doneRow2.click();
          const focused2 = page.locator(
            `[data-slot="follow-up-thread"][data-follow-up-id="${followUp2}"][data-focused="true"]`,
          );
          await expect(focused2).toBeVisible({ timeout: 20_000 });
          await expect(focused2.getByText("New agent")).toBeVisible();
          await expect(
            page
              .locator(`[data-slot="follow-up-thread"][data-follow-up-id="${followUp1}"]`)
              .getByText("Original conversation")
              .first(),
          ).toBeVisible();
          await saveThemedShots(page, "discussion-responders");
        } finally {
          trusted.dispose();
        }
      },
      {
        webOrigin,
        bindings: { SIGO_EXPLAINERS_ENABLED: "true" },
        destinationRequiresApproval: false,
      },
    );
  } finally {
    await web.dispose();
  }
});

test("Codex delivers sequentially to original conversation with busy/draft safety, handles --clarify reply, and falls back to New agent after terminal exit", async () => {
  const fixtureHost = process.env.SIGO_TEST_DELIVERY_HOST;
  test.skip(
    !process.env.SIGO_TEST_HC || !fixtureHost,
    "Requires an isolated real herdr-core and the Rust explainer_delivery_fixture example.",
  );
  test.setTimeout(210_000);
  await withComputers(
    async (fixture) => {
      const { service, account, id: environmentId, to, destinationSocket } = fixture;
      const stateDir = String(to.SIGO_STATE_DIR);
      const temp = realpathSync(String(to.HOME));
      const repo = join(temp, "codex-repo");
      const bin = join(temp, "fixture-bin");
      initFixtureRepo(repo, to);
      mkdirSync(bin, { recursive: true });

      const token = fixture.clientEnv(to).SIGO_TOKEN;
      if (!token) throw new Error("Fixture Account token missing");
      const credentialInput =
        JSON.stringify({
          service: service.origin.origin,
          account: account.accountId,
          bearer: token,
        }) + "\n";

      const host = { ...to, PATH: `${bin}:${to.PATH}` };
      await fixture.restartDestination(host, fixtureHost, credentialInput);

      const device = await createDevice();
      const trusted = await fixtureSecureChannel(service, account, environmentId, device, true);
      const initialPage = join(temp, "original.html");
      writeFileSync(initialPage, PAGE_HTML);

      const codexChat = crypto.randomUUID();
      const sessionId = crypto.randomUUID();
      const transcript = join(temp, "codex-rollout.jsonl");
      writeFileSync(
        transcript,
        JSON.stringify({
          type: "session_meta",
          payload: { id: sessionId, cwd: repo, cli_version: "0.175.0" },
        }) + "\n",
      );
      mkdirSync(join(stateDir, "codex-chat"), { recursive: true });
      writeFileSync(
        join(stateDir, "codex-chat", `${codexChat}.json`),
        JSON.stringify({ session_id: sessionId, transcript_path: transcript }),
      );

      const codexBin = join(bin, "codex");
      writeCodexFixture({
        binPath: codexBin,
        temp,
        stateDir,
        repo,
        serviceOrigin: service.origin.origin,
        initialPage,
      });

      try {
        const launch = await coreRpc(destinationSocket, "terminal.run", {
          argv: [codexBin, "interactive"],
          cwd: repo,
          no_parent: true,
          labels: { "sigo.codex-chat": codexChat },
        });
        expect(launch?.error).toBeUndefined();
        const originalAddress = z.object({ address: z.string() }).parse(launch?.result).address;
        await expect
          .poll(() => existsSync(join(temp, "codex-ready")), { timeout: 20_000 })
          .toBe(true);
        await approvePublicationConsent(stateDir, await fixture.destinationOrigin());

        const auth = { Authorization: `Bearer ${account.sessionToken}` };
        const summaries = z.object({
          items: z.array(z.object({ id: z.uuid(), version: z.number() })),
        });
        const getSummaries = async () =>
          summaries.parse(await (await service.fetch("/v1/explainers", { headers: auth })).json())
            .items;
        await expect.poll(async () => (await getSummaries()).length, { timeout: 25_000 }).toBe(1);
        const explainerId = (await getSummaries())[0]!.id;
        const versionBody = explainerVersionSchema.parse(
          await (
            await service.fetch(`/v1/explainers/${explainerId}/versions/1`, { headers: auth })
          ).json(),
        );
        expect(versionBody.origin?.conversation).toEqual({ agent: "codex", id: sessionId });
        const coreId = versionBody.origin?.terminal?.coreId;
        expect(coreId).toBeTruthy();

        const probe = async () => {
          const res = await trusted.rpc.unary(
            SourceComparisonService.method.probeFollowUpResponder,
            {
              operationId: crypto.randomUUID(),
              coreId: coreId!,
              terminalAddress: originalAddress,
              agent: "codex",
              conversationId: sessionId,
            },
          );
          return followUpResponderProbeResponseSchema.parse({
            responder:
              res.responder === FollowUpResponderKind.ORIGINAL_CONVERSATION
                ? "original-conversation"
                : "new-agent",
            busy: res.busy,
          });
        };
        await expect.poll(probe, { timeout: 15_000 }).toEqual({
          responder: "original-conversation",
          busy: false,
        });

        const listUrl = `/v1/explainers/${explainerId}/follow-ups`;
        const getFollowUp = async (id: string) => {
          const items = followUpListSchema.parse(
            await (await service.fetch(listUrl, { headers: auth })).json(),
          ).items;
          return items.find((item) => item.followUpId === id);
        };
        const readReceived = () =>
          existsSync(join(temp, "codex-original-received.jsonl"))
            ? readFileSync(join(temp, "codex-original-received.jsonl"), "utf8")
                .trim()
                .split("\n")
                .map((line) => z.string().parse(JSON.parse(line)))
            : [];

        // 1. Working turn + human unsent draft on Codex prompt ("› my codex draft").
        writeFileSync(join(temp, "set-working"), "1");
        await expect
          .poll(() => existsSync(join(temp, "set-working.ack")), { timeout: 10_000 })
          .toBe(true);
        const followUp1 = crypto.randomUUID();
        expect(
          (
            await signAndSendFollowUp({
              service,
              accountId: account.accountId,
              sessionToken: account.sessionToken,
              device,
              explainerId,
              environmentId,
              followUpId: followUp1,
              revision: 1,
              question: "Summarize the write order.",
              mode: "enqueue",
              expectedResponder: "original-conversation",
            })
          ).status,
        ).toBe(201);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        expect(readReceived()).toEqual([]);

        const typedCodex = await coreRpc(destinationSocket, "terminal.keys", {
          terminal: originalAddress,
          keys: ["m", "y", "space", "c", "o", "d", "e", "x", "space", "d", "r", "a", "f", "t"],
        });
        expect(typedCodex?.error).toBeUndefined();
        writeFileSync(join(temp, "set-done"), "1");
        await expect
          .poll(() => existsSync(join(temp, "set-done.ack")), { timeout: 10_000 })
          .toBe(true);
        await expect.poll(probe, { timeout: 10_000 }).toEqual({
          responder: "original-conversation",
          busy: true,
        });
        await new Promise((resolve) => setTimeout(resolve, 1800));
        expect(readReceived()).toEqual([]);

        const submittedCodex = await coreRpc(destinationSocket, "terminal.keys", {
          terminal: originalAddress,
          keys: ["enter"],
        });
        expect(submittedCodex?.error).toBeUndefined();
        await expect.poll(() => readReceived()[0], { timeout: 15_000 }).toBe("my codex draft");
        await expect
          .poll(() => getFollowUp(followUp1), { timeout: 30_000 })
          .toMatchObject({
            status: "answered",
            responder: "original-conversation",
            answer: "Original Codex answered directly.",
          });

        // 2. Sequential follow-up #2 on the SAME original Codex terminal with --clarify + reply.
        const followUp2 = crypto.randomUUID();
        expect(
          (
            await signAndSendFollowUp({
              service,
              accountId: account.accountId,
              sessionToken: account.sessionToken,
              device,
              explainerId,
              environmentId,
              followUpId: followUp2,
              revision: 1,
              question: "Clarify first before checking commits.",
              mode: "enqueue",
              expectedResponder: "original-conversation",
            })
          ).status,
        ).toBe(201);
        await expect
          .poll(() => getFollowUp(followUp2), { timeout: 30_000 })
          .toMatchObject({
            status: "needs-you",
            responder: "original-conversation",
            answer: "Which commit range should Codex verify?",
          });

        expect(
          (
            await signAndSendFollowUp({
              service,
              accountId: account.accountId,
              sessionToken: account.sessionToken,
              device,
              explainerId,
              environmentId,
              followUpId: followUp2,
              revision: 2,
              question: "Only HEAD please.",
              mode: "reply",
              expectedResponder: "original-conversation",
            })
          ).status,
        ).toBe(200);
        await expect
          .poll(() => getFollowUp(followUp2), { timeout: 30_000 })
          .toMatchObject({
            status: "answered",
            revision: 2,
            responder: "original-conversation",
            answer: "Original Codex verified HEAD cleanly.",
          });

        // 3. Terminal exit -> probe reports new-agent -> Follow-up #3 falls back cleanly.
        writeFileSync(join(temp, "exit-codex"), "1");
        await expect.poll(probe, { timeout: 15_000 }).toEqual({
          responder: "new-agent",
          busy: false,
        });

        const followUp3 = crypto.randomUUID();
        expect(
          (
            await signAndSendFollowUp({
              service,
              accountId: account.accountId,
              sessionToken: account.sessionToken,
              device,
              explainerId,
              environmentId,
              followUpId: followUp3,
              revision: 1,
              question: "Fallback after Codex exits.",
              mode: "enqueue",
              expectedResponder: "original-conversation",
            })
          ).status,
        ).toBe(201);
        await expect
          .poll(() => getFollowUp(followUp3), { timeout: 30_000 })
          .toMatchObject({
            status: "answered",
            responder: "new-agent",
            answer: "Fallback new Codex agent answered after terminal exit.",
          });
        expect(
          readFileSync(join(temp, "codex-new-agent-starts.jsonl"), "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line)),
        ).toEqual(["Fallback after Codex exits."]);
      } finally {
        trusted.dispose();
      }
    },
    { bindings: { SIGO_EXPLAINERS_ENABLED: "true" }, destinationRequiresApproval: false },
  );
});

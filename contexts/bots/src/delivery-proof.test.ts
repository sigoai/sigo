import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BrainEnginePort } from "@sigo/bot-tooling";
import { createReadOnlyGitRunner } from "@sigo/environment/server";
import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  formatDecisionResolvedLine,
  formatDeliveryElapsed,
  formatDeliveryMaterialsSummary,
  type BotStreamEvent,
} from "./contract.ts";
import {
  BOT_MIGRATIONS,
  captureWorktreeDiff,
  createBotFileStore,
  createBotService,
  createBotStore,
  type BotRunPort,
  type BotService,
} from "./server.ts";

let root: string;
let service: BotService | undefined;
let closeAll: (() => Promise<void>) | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-bots-delivery-"));
});

afterEach(async () => {
  await closeAll?.();
  closeAll = undefined;
  service = undefined;
  rmSync(root, { recursive: true, force: true });
});

async function setupDeliveryService(options?: { now?: () => number }) {
  const sqlite = openNodeSqliteStore(join(root, "bots.sqlite"), { privateDir: true });
  runNamespaceMigrations(sqlite, [BOT_MIGRATIONS]);
  const files = createBotFileStore(join(root, "bots"));
  const store = createBotStore(sqlite, files);

  const spawned: Array<{ runId: string; taskId: string; address: string; cwd?: string }> = [];
  const sentInputs: Array<{ address: string; text: string }> = [];
  let seq = 0;

  const runPort: BotRunPort = {
    async spawnRun(input) {
      seq += 1;
      const address = `t${seq}`;
      spawned.push({
        runId: input.runId,
        taskId: input.taskId,
        address,
        ...(input.cwd !== undefined && { cwd: input.cwd }),
      });
      return {
        coreId: "core-local",
        terminalAddress: address,
        ...(input.cwd !== undefined && { worktreePath: input.cwd }),
        command: input.command ?? "claude",
      };
    },
    async sendRunInput(input) {
      sentInputs.push({ address: input.terminal.address, text: input.text });
      return { sent: true };
    },
    async sendRunKeys() {
      return { sent: true };
    },
    async stopRun() {},
    async readRunTail() {
      return [];
    },
  };

  const brainEvents: Array<{ botId: string; content: string }> = [];
  const engine: BrainEnginePort = {
    async ensureBotSession() {},
    async configureBotSession() {},
    async deleteBotSession() {},
    async submitEvent(req) {
      brainEvents.push({ botId: req.botId, content: req.content });
      return {
        operationId: req.operationId,
        async wait() {
          return { status: "done", answerText: "Resumed task with your feedback." };
        },
        async abort() {},
      };
    },
    async deliverToolSignal() {
      return true;
    },
    async listParkedTools() {
      return [];
    },
    async nextWakeAt() {
      return null;
    },
    async waitForIdle() {},
    async close() {},
  };

  service = createBotService({
    environmentId: "env-local",
    environmentName: "Test Mac",
    store,
    files,
    engine,
    model: { provider: "faux", modelId: "faux-1" },
    runPort,
    ...(options?.now && { now: options.now }),
  });

  closeAll = async () => {
    await service?.close();
    await engine.close();
    sqlite.close();
  };

  const created = await service.createBot({
    name: "Iris",
    preset: "issue-to-pr",
    avatar: { seed: 1, tone: 1 },
  });

  return { service, bot: created.bot, spawned, sentInputs, brainEvents };
}

describe("Delivery evidence (Proof), read-only git diff capture, and merge approval lifecycle (SIGO-373)", () => {
  test("persists structured Proof, opens Delivery DecisionCard, supersedes stale deliveries, handles Request changes and Approve merge", async () => {
    let clock = 500_000;
    const { service, bot, sentInputs } = await setupDeliveryService({ now: () => clock });
    const events: BotStreamEvent[] = [];
    service.subscribe((event) => events.push(event));

    const { task } = await service.createTask({
      botId: bot.id,
      title: "Safari pay button unresponsive to clicks",
      acceptanceCriteria: [
        "Safari 17: pay window opens within 300 ms of click",
        "Chrome and Firefox behavior unchanged",
        "VoiceOver reads the button state",
      ],
    });

    clock += 18 * 60 * 1000;
    const firstDelivery = service.submitDeliveryProof({
      botId: bot.id,
      taskId: task.id,
      summary: [
        "Trigger on pointerup instead of click, bypassing the Safari click delay",
        "Make the pay button keyboard-reachable (Enter / Space)",
        "Add two e2e tests: one for Safari, one for Chrome",
      ],
      criteria: [
        {
          id: "ac_1",
          text: "Safari 17: pay window opens within 300 ms of click",
          status: "verified",
          note: "e2e",
        },
        {
          id: "ac_2",
          text: "Chrome and Firefox behavior unchanged",
          status: "verified",
          note: "e2e",
        },
        {
          id: "ac_3",
          text: "VoiceOver reads the button state",
          status: "pending",
          note: "needs your check",
        },
      ],
      checks: ["Unit tests 412 passed", "e2e 18 passed", "CI passed"],
      media: [
        {
          id: "shot_1",
          kind: "screenshot",
          label: "Safari · pay page",
          mimeType: "image/png",
          dataUrl: "data:image/png;base64,iVBORw0KGgo=",
        },
        {
          id: "rec_1",
          kind: "recording",
          label: "Recording 0:42",
          mimeType: "video/webm",
          durationLabel: "0:42",
        },
      ],
      preview: {
        state: "asleep",
        title: "Live preview · pay-41",
        note: "Cloud environment idle for 30 min; wakes in about 5 s",
        targetUrl: "http://127.0.0.1:4173/pay",
        environmentKind: "cloud",
        wakeEstimateSeconds: 5,
      },
      files: [
        {
          path: "src/pay/pay-button.tsx",
          status: "modified",
          add: 38,
          del: 12,
          diff: "@@ -1,2 +1,2 @@\n-onClick={pay}\n+onPointerUp={pay}",
        },
        {
          path: "src/pay/use-pay-click.ts",
          status: "added",
          add: 64,
          del: 0,
          diff: "@@ -0,0 +1,2 @@\n+export function usePayClick() {}",
        },
      ],
      prUrl: "https://github.com/sigo-sh/sigo/pull/10812",
      prLabel: "PR #10812",
    });

    expect(firstDelivery.proof.additions).toBe(102);
    expect(firstDelivery.proof.deletions).toBe(12);
    expect(firstDelivery.proof.totalFiles).toBe(2);
    expect(firstDelivery.proof.elapsedLabel).toBe("18m elapsed");
    expect(firstDelivery.card.kind).toBe("delivery");
    expect(firstDelivery.card.status).toBe("pending");
    expect(firstDelivery.task.status).toBe("needs_you");
    expect(firstDelivery.task.prLabel).toBe("PR #10812");

    // Helper formatting checks
    expect(formatDeliveryElapsed(18 * 60 * 1000)).toBe("18m elapsed");
    expect(formatDeliveryMaterialsSummary(firstDelivery.proof)).toContain("screenshot");

    // Live preview wakes from asleep -> ready and updates both proof and Delivery DecisionCard.
    const woken = service.updateProofPreviewState(bot.id, firstDelivery.proof.id, {
      state: "ready",
      note: "End-to-end encrypted, opens only on your trusted devices",
    });
    expect(woken?.proof.preview.state).toBe("ready");
    expect(woken?.card?.kind === "delivery" ? woken.card.payload.previewState : undefined).toBe(
      "ready",
    );
    expect(events.some((event) => event.kind === "proof_updated")).toBe(true);

    // "Request changes..." collapses the card, records structured feedback in conversation,
    // returns task to in_progress, and routes the feedback to the active Run!
    clock += 60_000;
    const reqChanges = await service.answerDecisionCard(
      {
        botId: bot.id,
        cardId: firstDelivery.card.id,
        expectedVersion: firstDelivery.card.version,
        answer: { decision: "request_changes", note: "Also add aria-busy during payment submit." },
        deviceLabel: "This computer",
      },
      "This computer",
    );
    expect(reqChanges.ok).toBe(true);
    if (!reqChanges.ok) throw new Error("Expected ok");
    expect(reqChanges.task?.status).toBe("in_progress");
    expect(sentInputs).toContainEqual({
      address: "t1",
      text: "Changes requested on #1: Also add aria-busy during payment submit.",
    });

    const detailAfterChanges = service.getBot(bot.id);
    expect(
      detailAfterChanges?.items.some(
        (item) =>
          item.kind === "user_message" &&
          item.replyToCardId === firstDelivery.card.id &&
          item.text.includes("aria-busy"),
      ),
    ).toBe(true);

    // Submit a second delivery (revision 2) and then a third before answering the second:
    // the second pending Delivery card must be superseded as stale!
    clock += 120_000;
    const secondDelivery = service.submitDeliveryProof({
      botId: bot.id,
      taskId: task.id,
      summary: ["Added aria-busy attribute while payment is in flight"],
      criteria: firstDelivery.proof.criteria,
      checks: ["Unit tests 414 passed", "CI passed"],
      media: [],
      preview: { state: "unavailable", note: "Only unit test changes in this pass" },
      files: [
        {
          path: "src/pay/pay-button.tsx",
          status: "modified",
          add: 12,
          del: 2,
          diff: "@@ -10,1 +10,2 @@\n+aria-busy={busy}",
        },
      ],
      prLabel: "PR #10812",
    });

    clock += 30_000;
    const thirdDelivery = service.submitDeliveryProof({
      botId: bot.id,
      taskId: task.id,
      summary: ["Final polish + VoiceOver verified"],
      criteria: firstDelivery.proof.criteria.map((c) => ({ ...c, status: "verified" as const })),
      checks: ["Unit tests 414 passed", "CI passed"],
      media: [],
      preview: {
        state: "ready",
        title: "Live preview · pay-41",
        targetUrl: "http://127.0.0.1:4173/pay",
      },
      files: [
        {
          path: "src/pay/pay-button.tsx",
          status: "modified",
          add: 15,
          del: 2,
          diff: "@@ -10,1 +10,3 @@\n+aria-busy={busy}",
        },
      ],
      prLabel: "PR #10812",
    });

    const secondCardAfter = service
      .listDecisionCards(bot.id)
      .find((card) => card.id === secondDelivery.card.id);
    expect(secondCardAfter?.status).toBe("superseded");
    expect(secondCardAfter?.staleReason).toContain("new commits");

    // Reverse-chronological proofs list in Materials
    const listedProofs = service.listDeliveryProofs(bot.id);
    expect(listedProofs.map((p) => p.id)).toEqual([
      thirdDelivery.proof.id,
      secondDelivery.proof.id,
      firstDelivery.proof.id,
    ]);

    // "Approve merge" settles via CAS, marks task done, and formats settled receipt across devices!
    clock += 45_000;
    const approved = await service.answerDecisionCard(
      {
        botId: bot.id,
        cardId: thirdDelivery.card.id,
        expectedVersion: thirdDelivery.card.version,
        answer: { decision: "approve_merge" },
        deviceLabel: "iPhone",
      },
      "iPhone",
    );
    expect(approved.ok).toBe(true);
    if (!approved.ok) throw new Error("Expected ok");
    expect(approved.task?.status).toBe("done");
    expect(approved.task?.read).toBe(true);

    const localLine = formatDecisionResolvedLine(approved.card, "iPhone");
    expect(localLine.elsewhere).toBe(false);
    expect(localLine.text).toBe("You approved the merge · PR #10812 merged to main");

    const remoteLine = formatDecisionResolvedLine(approved.card, "This computer");
    expect(remoteLine.elsewhere).toBe(true);
    expect(remoteLine.text).toBe("Approved the merge on iPhone");
  });

  test("captureWorktreeDiff reads read-only git diffs with --no-ext-diff --no-textconv and classifies binary/oversized files safely", async () => {
    // Non-git directory returns empty cleanly without throwing.
    const nonGit = await captureWorktreeDiff(root);
    expect(nonGit).toEqual({ additions: 0, deletions: 0, files: [], totalFiles: 0 });

    const repoDir = join(root, "repo");
    execFileSync("git", ["init", "-q", repoDir]);
    execFileSync("git", ["config", "user.email", "bot@example.com"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Sigo Bot"], { cwd: repoDir });

    writeFileSync(join(repoDir, "app.ts"), "export const a = 1;\nexport const b = 2;\n");
    writeFileSync(join(repoDir, "logo.bin"), Buffer.from([0x00, 0x01, 0x02, 0x03]));
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: repoDir });

    // Modify text file, modify binary file, and add a new large file.
    writeFileSync(
      join(repoDir, "app.ts"),
      "export const a = 10;\nexport const b = 2;\nexport const c = 3;\n",
    );
    writeFileSync(join(repoDir, "logo.bin"), Buffer.from([0x00, 0xff, 0xfe, 0xfd, 0x00]));
    writeFileSync(join(repoDir, "huge.txt"), "x".repeat(800) + "\n".repeat(10));

    const captured = await captureWorktreeDiff(repoDir, { maxFileDiffBytes: 512 });
    expect(captured.totalFiles).toBe(3);
    expect(captured.additions).toBeGreaterThanOrEqual(2);
    expect(captured.deletions).toBeGreaterThanOrEqual(1);

    const appFile = captured.files.find((f) => f.path === "app.ts");
    expect(appFile?.status).toBe("modified");
    expect(appFile?.add).toBe(2);
    expect(appFile?.del).toBe(1);
    expect(appFile?.diff).toContain("+export const a = 10;");

    const binFile = captured.files.find((f) => f.path === "logo.bin");
    expect(binFile?.binary).toBe(true);
    expect(binFile?.status).toBe("binary");

    const hugeFile = captured.files.find((f) => f.path === "huge.txt");
    expect(hugeFile?.oversized).toBe(true);
    expect(hugeFile?.status).toBe("oversized");
    expect(hugeFile?.add).toBeGreaterThan(0);
  });

  test("captureWorktreeDiff blocks malicious repo config traps and marks timeout/failure as unavailable without throwing", async () => {
    const sentinels = join(root, "sentinels");
    mkdirSync(sentinels);
    const trap = (name: string): string => {
      const script = join(root, `${name}.sh`);
      writeFileSync(script, `#!/bin/sh\necho "$0 $*" > "${join(sentinels, name)}"\nexit 1\n`);
      chmodSync(script, 0o755);
      return script;
    };

    const repoDir = join(root, "trapped-repo");
    execFileSync("git", ["init", "-q", repoDir]);
    execFileSync("git", ["config", "user.email", "bot@example.com"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Sigo Bot"], { cwd: repoDir });
    writeFileSync(join(repoDir, "a.txt"), "before\n");
    writeFileSync(join(repoDir, ".gitattributes"), "*.txt diff=evil\n");
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: repoDir });

    execFileSync("git", ["config", "core.fsmonitor", trap("fsmonitor")], { cwd: repoDir });
    execFileSync("git", ["config", "diff.external", trap("external-diff")], { cwd: repoDir });
    execFileSync("git", ["config", "diff.evil.textconv", trap("textconv")], { cwd: repoDir });
    execFileSync("git", ["config", "core.pager", trap("pager")], { cwd: repoDir });

    writeFileSync(join(repoDir, "a.txt"), "after\n");

    const safe = await captureWorktreeDiff(repoDir);
    expect(safe.unavailable).toBeUndefined();
    expect(safe.totalFiles).toBe(1);
    expect(readdirSync(sentinels)).toEqual([]);

    const slowGit = join(root, "slow-git.sh");
    writeFileSync(slowGit, "#!/bin/sh\nexec sleep 5\n");
    chmodSync(slowGit, 0o755);
    const timedOut = await captureWorktreeDiff(repoDir, {
      git: createReadOnlyGitRunner({ git: slowGit, timeoutMs: 60 }),
    });
    expect(timedOut).toEqual({
      additions: 0,
      deletions: 0,
      files: [],
      totalFiles: 0,
      unavailable: true,
      unavailableReason: "timeout",
    });

    const failGit = join(root, "fail-git.sh");
    writeFileSync(failGit, "#!/bin/sh\necho 'fatal: broken repo' >&2\nexit 128\n");
    chmodSync(failGit, 0o755);
    const failed = await captureWorktreeDiff(repoDir, {
      git: createReadOnlyGitRunner({ git: failGit, timeoutMs: 5_000 }),
    });
    expect(failed).toEqual({
      additions: 0,
      deletions: 0,
      files: [],
      totalFiles: 0,
      unavailable: true,
      unavailableReason: "failed",
    });
  });
});

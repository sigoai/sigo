import { createHmac } from "node:crypto";

import { hasUntrustedContentWrapper } from "@sigo/bot-tooling";
import { describe, expect, test } from "vitest";

import {
  buildMaskedWebhookUrl,
  buildWebhookHooksOrigin,
  buildWebhookIngressUrl,
  scrubWebhookTokens,
  type ConditionTrigger,
  type RoutineOutputRecord,
  type RoutineSummary,
  type ScheduleTrigger,
} from "../contract.ts";
import {
  createUninitializedConditionState,
  evaluateConditionStep,
  resolveRearmThreshold,
} from "./condition.ts";
import { buildRoutineView } from "./routine-view.ts";
import {
  computeNextScheduleAt,
  computeStaggerOffsetMs,
  parseCronExpression,
  validateScheduleTrigger,
} from "./schedule.ts";
import {
  extractWebhookDedupKey,
  formatUntrustedWebhookPayload,
  verifyWebhookHmac,
} from "./webhook.ts";

describe("ScheduleTrigger cron and interval scheduling", () => {
  test("parses standard 5-field cron expressions and rejects invalid syntax", () => {
    const parsed = parseCronExpression("*/15 9-17 * * 1-5");
    expect(parsed).not.toBeNull();
    expect(parsed?.minutes.has(0)).toBe(true);
    expect(parsed?.minutes.has(15)).toBe(true);
    expect(parsed?.minutes.has(30)).toBe(true);
    expect(parsed?.minutes.has(45)).toBe(true);
    expect(parsed?.minutes.has(10)).toBe(false);
    expect(parsed?.hours.has(9)).toBe(true);
    expect(parsed?.hours.has(17)).toBe(true);
    expect(parsed?.daysOfWeek.has(1)).toBe(true);
    expect(parsed?.daysOfWeek.has(0)).toBe(false);

    expect(parseCronExpression("60 * * * *")).toBeNull();
    expect(parseCronExpression("* * *")).toBeNull();
    expect(
      validateScheduleTrigger({ kind: "schedule", scheduleKind: "cron", cron: "bad" }),
    ).not.toBeNull();
  });

  test("computes exact next UTC fire time for cron and interval schedules", () => {
    const cronTrigger: ScheduleTrigger = {
      kind: "schedule",
      scheduleKind: "cron",
      cron: "30 9 * * 1-5",
      timezone: "UTC",
    };
    // Friday 2026-12-04 09:30:00Z -> next weekday 09:30Z is Monday 2026-12-07 09:30:00Z.
    const fridayAtNineThirty = Date.UTC(2026, 11, 4, 9, 30, 0);
    const next = computeNextScheduleAt(cronTrigger, fridayAtNineThirty);
    expect(next).toBe(Date.UTC(2026, 11, 7, 9, 30, 0));

    const intervalTrigger: ScheduleTrigger = {
      kind: "schedule",
      scheduleKind: "interval",
      intervalMs: 15 * 60 * 1000,
    };
    expect(computeNextScheduleAt(intervalTrigger, 1_000_000)).toBe(1_900_000);
  });

  test("staggers polling offsets deterministically per routineId", () => {
    const a = computeStaggerOffsetMs("rtn_alpha", 60_000);
    const b = computeStaggerOffsetMs("rtn_beta", 60_000);
    expect(a).toBe(computeStaggerOffsetMs("rtn_alpha", 60_000));
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(15_000);
    expect(b).toBeGreaterThanOrEqual(0);
    expect(b).toBeLessThan(15_000);
  });
});

describe("ConditionTrigger deterministic hysteresis state machine", () => {
  const trigger: ConditionTrigger = {
    kind: "condition",
    source: {
      sourceKind: "connector",
      connectionId: "conn_1",
      toolName: "sentry_list_issues",
      args: {},
      metric: "unresolved_errors",
    },
    operator: "gte",
    threshold: 10,
    pollIntervalMs: 60_000,
  };

  test("sets initial Armed baseline without firing even if initial reading exceeds threshold", () => {
    const initial = createUninitializedConditionState();
    const step1 = evaluateConditionStep(
      trigger,
      initial,
      { value: 15, fingerprint: "15", summary: "15 errors", checkedAt: 1_000 },
      1_000,
    );
    expect(step1.fired).toBe(false);
    expect(step1.nextState.state).toBe("armed");
    expect(step1.nextState.baselineValue).toBe(15);
  });

  test("fires once on threshold crossing, suppresses in deadband, and re-arms only across hysteresis", () => {
    // Built-in default re-arm threshold for >= 10 is floor(10 * 0.8) = 8.
    expect(resolveRearmThreshold(trigger)).toBe(8);

    // 1. Baseline at 4 -> armed, no fire.
    const s1 = evaluateConditionStep(
      trigger,
      createUninitializedConditionState(),
      { value: 4, fingerprint: "4", summary: "4 errors", checkedAt: 1_000 },
      1_000,
    );
    expect(s1.fired).toBe(false);
    expect(s1.nextState.state).toBe("armed");

    // 2. Reading 9 (below 10) -> armed, no fire.
    const s2 = evaluateConditionStep(
      trigger,
      s1.nextState,
      { value: 9, fingerprint: "9", summary: "9 errors", checkedAt: 2_000 },
      2_000,
    );
    expect(s2.fired).toBe(false);
    expect(s2.nextState.state).toBe("armed");

    // 3. Reading 10 -> crosses >= 10 -> fires ONCE and enters triggered.
    const s3 = evaluateConditionStep(
      trigger,
      s2.nextState,
      { value: 10, fingerprint: "10", summary: "10 errors", checkedAt: 3_000 },
      3_000,
    );
    expect(s3.fired).toBe(true);
    expect(s3.nextState.state).toBe("triggered");

    // 4. Reading 12 (still high) -> suppressed.
    const s4 = evaluateConditionStep(
      trigger,
      s3.nextState,
      { value: 12, fingerprint: "12", summary: "12 errors", checkedAt: 4_000 },
      4_000,
    );
    expect(s4.fired).toBe(false);
    expect(s4.rearmed).toBe(false);
    expect(s4.nextState.state).toBe("triggered");

    // 5. Reading 9 (inside hysteresis deadband: > 8 and < 10) -> still triggered, does NOT re-arm!
    const s5 = evaluateConditionStep(
      trigger,
      s4.nextState,
      { value: 9, fingerprint: "9", summary: "9 errors", checkedAt: 5_000 },
      5_000,
    );
    expect(s5.fired).toBe(false);
    expect(s5.rearmed).toBe(false);
    expect(s5.nextState.state).toBe("triggered");

    // 6. Spike back to 11 without crossing hysteresis -> still suppressed!
    const s6 = evaluateConditionStep(
      trigger,
      s5.nextState,
      { value: 11, fingerprint: "11", summary: "11 errors", checkedAt: 6_000 },
      6_000,
    );
    expect(s6.fired).toBe(false);
    expect(s6.nextState.state).toBe("triggered");

    // 7. Drop to 8 (crosses <= rearmThreshold 8) -> re-arms without firing.
    const s7 = evaluateConditionStep(
      trigger,
      s6.nextState,
      { value: 8, fingerprint: "8", summary: "8 errors", checkedAt: 7_000 },
      7_000,
    );
    expect(s7.fired).toBe(false);
    expect(s7.rearmed).toBe(true);
    expect(s7.nextState.state).toBe("armed");

    // 8. Spike back to 10 after re-arm -> fires again!
    const s8 = evaluateConditionStep(
      trigger,
      s7.nextState,
      { value: 10, fingerprint: "10", summary: "10 errors", checkedAt: 8_000 },
      8_000,
    );
    expect(s8.fired).toBe(true);
    expect(s8.nextState.state).toBe("triggered");
  });

  test("preserves state and never fires or re-arms on unavailable readings (null value and null fingerprint)", () => {
    const unavailable = {
      value: null,
      fingerprint: null,
      summary: "Repository status unavailable (timeout)",
      checkedAt: 2_000,
    };

    // Uninitialized stays uninitialized so a startup timeout does not arm with a null baseline.
    const fromInit = evaluateConditionStep(
      trigger,
      createUninitializedConditionState(),
      unavailable,
      2_000,
    );
    expect(fromInit.fired).toBe(false);
    expect(fromInit.rearmed).toBe(false);
    expect(fromInit.nextState.state).toBe("uninitialized");
    expect(fromInit.nextState.lastCheckedAt).toBe(2_000);

    // Armed branch_changed preserves previous fingerprint across a transient unavailable probe.
    const branchTrigger: ConditionTrigger = {
      kind: "condition",
      source: { sourceKind: "repository", repoPath: "/repo", metric: "branch_changed" },
      operator: "changed",
      pollIntervalMs: 60_000,
    };
    const armed = evaluateConditionStep(
      branchTrigger,
      createUninitializedConditionState(),
      { value: null, fingerprint: "main", summary: "Current branch is main", checkedAt: 1_000 },
      1_000,
    );
    const duringOutage = evaluateConditionStep(branchTrigger, armed.nextState, unavailable, 2_000);
    expect(duringOutage.fired).toBe(false);
    expect(duringOutage.nextState.state).toBe("armed");
    expect(duringOutage.nextState.lastFingerprint).toBe("main");
  });
});

describe("Webhook HMAC verification, token scrubbing, dedup, and untrusted wrapping", () => {
  test("verifies constant-time HMAC-SHA256 signatures and fails closed on tampering", () => {
    const body = Buffer.from(JSON.stringify({ event: "issue.created", id: 42 }), "utf8");
    const secret = "whsec_super_secret_12345";
    const validSig = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

    expect(
      verifyWebhookHmac({
        rawBody: body,
        headers: { "X-Hub-Signature-256": validSig },
        secret,
      }),
    ).toEqual({ ok: true });

    expect(
      verifyWebhookHmac({
        rawBody: body,
        headers: {
          "x-hub-signature-256":
            "sha256=0000000000000000000000000000000000000000000000000000000000000000",
        },
        secret,
      }).ok,
    ).toBe(false);

    expect(
      verifyWebhookHmac({
        rawBody: body,
        headers: {},
        secret,
      }).ok,
    ).toBe(false);
  });

  test("scrubs accidental webhook URLs and raw tokens pasted into chat", () => {
    const hooksOrigin = buildWebhookHooksOrigin("https://relay.sigo.sh");
    expect(hooksOrigin).toBe("https://hooks.sigo.sh");
    const url = buildWebhookIngressUrl(hooksOrigin, "wh_secretTokenAbcdef1234567890");
    expect(buildMaskedWebhookUrl(hooksOrigin)).toBe("https://hooks.sigo.sh/wh/••••••••");

    const scrubbed = scrubWebhookTokens(
      `Here is my hook ${url} and raw token wh_anotherSecretToken9876543210 please test`,
    );
    expect(scrubbed.redactedCount).toBe(2);
    expect(scrubbed.scrubbedText).not.toContain("wh_secretTokenAbcdef1234567890");
    expect(scrubbed.scrubbedText).not.toContain("wh_anotherSecretToken9876543210");
    expect(scrubbed.scrubbedText).toContain("[redacted webhook URL]");
    expect(scrubbed.scrubbedText).toContain("[redacted webhook token]");
  });

  test("extracts dedup keys from provider delivery headers and wraps webhook body as untrusted", () => {
    expect(extractWebhookDedupKey("deliv-1", { "X-GitHub-Delivery": "gh-evt-99" })).toBe(
      "x-github-delivery:gh-evt-99",
    );
    expect(extractWebhookDedupKey("deliv-2", {})).toBe("delivery:deliv-2");

    const wrapped = formatUntrustedWebhookPayload({
      routineName: "Sentry triage",
      method: "POST",
      path: "/wh/redacted",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": "sha256=should-not-appear",
      },
      bodyText: '{"title":"NullPointerException"}',
      coalescedCount: 3,
    });
    expect(hasUntrustedContentWrapper(wrapped.wrappedText)).toBe(true);
    expect(wrapped.taintSource).toBe("webhook:Sentry_triage");
    expect(wrapped.wrappedText).not.toContain("should-not-appear");
    expect(wrapped.wrappedText).toContain('"coalescedDeliveries": 3');
  });
});

describe("RoutineView narrow prompt builder", () => {
  test("assembles bounded RoutineView with Soul, Memory, CompactionMirror, Decisions, User messages, last 3 outputs, and SkillCatalog", () => {
    const routine: RoutineSummary = {
      id: "rtn_1234567890ab",
      environmentId: "env-1",
      botId: "bot_1",
      name: "Morning triage",
      instructions: "Check open issues and summarize priorities.",
      trigger: { kind: "schedule", scheduleKind: "cron", cron: "0 9 * * 1-5", timezone: "UTC" },
      modelSlot: "routineCheap",
      enabled: true,
      cooldownMs: 300_000,
      lastNotifiedAt: null,
      lastFiredAt: null,
      nextRunAt: null,
      version: 1,
      createdAt: 1000,
      updatedAt: 1000,
    };

    const outputs: RoutineOutputRecord[] = [1, 2, 3, 4].map((n) => ({
      id: `rout_${n}`,
      routineId: routine.id,
      botId: routine.botId,
      turnId: `turn_${n}`,
      triggerKind: "schedule",
      triggerSummary: `Run #${n}`,
      outputText: `Summary output #${n}`,
      modelSlot: "routineCheap",
      tainted: false,
      pushSuppressedReason: null,
      createdAt: 1000 + n * 100,
    }));

    const view = buildRoutineView({
      routine,
      soul: "# Nova\nTriage issues concisely.",
      memory: "- Prefer P0 Sentry errors first.",
      compactionMirror: {
        botId: "bot_1",
        compactionEpoch: 2,
        summary: "Reviewed auth module and deferred migration.",
        constraints: [
          {
            id: "c1",
            text: "Never deploy on Fridays",
            sourceQuote: "Never deploy on Fridays",
            recordedAt: 900,
            verified: true,
          },
        ],
        compactedThroughSeq: 10,
        updatedAt: 950,
      },
      activeDecisions: [
        { id: "card_1", kind: "delivery", title: "Merge PR #41", taskNumber: 41, createdAt: 980 },
      ],
      recentUserMessages: [{ seq: 11, text: "Focus on Safari checkout bug", createdAt: 990 }],
      recentRoutineOutputs: outputs,
      skillCatalogPrompt: "Available skills:\n- /sentry-hotfix: Reproduce and patch Sentry errors",
      triggerSummary: "Scheduled tick (0 9 * * 1-5 UTC)",
      triggerInput: "Scheduled morning check.",
      tainted: false,
    });

    const keys = view.sections.map((s) => s.key);
    expect(keys).toEqual([
      "soul",
      "memory",
      "compaction_mirror",
      "active_decisions",
      "recent_user_messages",
      "routine_history",
      "skill_catalog",
    ]);

    const historySection = view.sections.find((s) => s.key === "routine_history")?.content ?? "";
    expect(historySection).toContain("Summary output #1");
    expect(historySection).toContain("Summary output #2");
    expect(historySection).toContain("Summary output #3");
    expect(historySection).not.toContain("Summary output #4");

    const mirrorSection = view.sections.find((s) => s.key === "compaction_mirror")?.content ?? "";
    expect(mirrorSection).toContain("Never deploy on Fridays");
    expect(view.tainted).toBe(false);
    expect(view.promptText).toContain("Morning triage");
  });
});

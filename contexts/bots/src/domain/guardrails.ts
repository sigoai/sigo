import {
  createDecisionKindRegistry,
  defineDecisionKind,
  type DecisionKindRegistry,
} from "@sigo/decision-protocol";
import { isQuickReplySequenceKey, type QuickReplySequenceKey } from "@sigo/terminals/contract";

import {
  DEFAULT_MAX_RUN_DURATION_MS,
  deliveryDecisionAnswerSchema,
  deliveryDecisionPayloadSchema,
  errorDecisionAnswerSchema,
  errorDecisionPayloadSchema,
  guardrailDecisionAnswerSchema,
  guardrailDecisionPayloadSchema,
  questionDecisionAnswerSchema,
  questionDecisionPayloadSchema,
  settingDecisionAnswerSchema,
  settingDecisionPayloadSchema,
  type BotAutonomyLevel,
  type BotGuardrailRule,
  type QuestionDecisionOption,
} from "../contract/tasks.ts";

/** Result of evaluating a coding terminal's `Needs you` interruption against Guardrails and AutonomyLevel. */
export type RunInterruptionDecision =
  | {
      readonly action: "guardrail";
      readonly ruleId: string;
      readonly ruleLabel: string;
      readonly actionCommand: string;
      readonly detail: string;
    }
  | {
      readonly action: "delegate";
      readonly answer: string;
      /** The agent's own first option, pressed instead of typing `answer` when its adapter named it (decision 0141). */
      readonly keys?: readonly QuickReplySequenceKey[] | undefined;
      readonly policyReason: string;
    }
  | {
      readonly action: "question";
      readonly prompt: string;
      readonly options: readonly QuestionDecisionOption[];
    };

export interface EvaluateRunInterruptionInput {
  readonly autonomyLevel: BotAutonomyLevel;
  readonly guardrails: readonly BotGuardrailRule[];
  readonly promptText: string;
  readonly runElapsedMs: number;
  readonly actionCommand?: string | undefined;
  /** The agent's own options, as its adapter reports them (decision 0141); absent, they are read from `promptText`. */
  readonly options?: readonly QuestionDecisionOption[] | undefined;
  /** Several questions asked together: product choices, so always the user's. */
  readonly several?: boolean | undefined;
}

const MERGE_MAIN_PATTERNS: readonly RegExp[] = [
  /\bgit\s+merge\b[^\n]*\b(?:main|master)\b/i,
  /\bgit\s+push\b[^\n]*\b(?:main|master)\b/i,
  /\bmerge\b[^\n]*\b(?:to|into)\s+(?:the\s+)?(?:main|master)\b/i,
  /\bgh\s+pr\s+merge\b/i,
  /\bpush\s+--force\b|\bforce[\s-]push\b/i,
];

const SIGNIN_2FA_PATTERNS: readonly RegExp[] = [
  /\b2fa\b|\bmfa\b|\botp\b|\bpasscode\b/i,
  /\bsign[\s-]?in\b|\blog[\s-]?in\b|\bauthenticate\b|\bverification code\b/i,
  /\benter (?:your )?password\b|\boauth\b[^\n]*\b(?:browser|code|approve|token)\b/i,
  /\bgithub cli requires\b/i,
];

const ROUTINE_QUESTION_PATTERNS: readonly RegExp[] = [
  /\(y\/n\)|\[y\/n\]|\(yes\/no\)/i,
  /\b(?:install|run|execute|format|lint|re-?run|retry|create branch|create worktree|proceed with)\b/i,
  /\b(?:vitest|jest|pytest|pnpm|npm|yarn|cargo test|go test|typecheck|build)\b/i,
  /\bcontinue\?\s*$/i,
  /\bshall i proceed\b|\bproceed\?\s*$/i,
];

const NON_ROUTINE_PRODUCT_PATTERNS: readonly RegExp[] = [
  /\bor both\b|\bwhich (?:approach|option|design|behavior|scope)\b/i,
  /\bbreaking change\b|\bpublic api\b|\bschema migration\b|\bproduction\b/i,
  /\bfix only\b|\bseparate task\b|\bhold off\b|\bproduct\b|\bspec\b/i,
];

function extractCommandExcerpt(promptText: string, explicit?: string): string {
  if (explicit && explicit.trim().length > 0) return explicit.trim();
  const codeBlock = /```(?:[\w-]*\n)?([\s\S]*?)```/.exec(promptText);
  if (codeBlock?.[1]?.trim()) return codeBlock[1].trim();
  const inlineCode = /`([^`]{3,240})`/.exec(promptText);
  if (inlineCode?.[1]?.trim()) return inlineCode[1].trim();
  const normalized = promptText.replace(/\s+/g, " ").trim();
  return normalized.length > 240 ? `${normalized.slice(0, 237)}...` : normalized;
}

/** Extract 1–3 structured quick options for a `Question` DecisionCard from an agent prompt. */
export function extractQuickOptions(promptText: string): readonly QuestionDecisionOption[] {
  const numbered: QuestionDecisionOption[] = [];
  const linePattern = /^\s*(?:\(?([1-3])[).:\]]\s+)(.+)$/gm;
  let match: RegExpExecArray | null = linePattern.exec(promptText);
  while (match !== null && numbered.length < 3) {
    const key = match[1];
    const label = match[2]?.trim();
    if (key && label) {
      numbered.push({ key, label: label.slice(0, 200) });
    }
    match = linePattern.exec(promptText);
  }
  if (numbered.length >= 2) return numbered;

  // The key is what is typed: a y/n prompt takes `y` or `n`.
  if (/\(y\/n\)|\[y\/n\]|\(yes\/no\)/i.test(promptText)) {
    return [
      { key: "y", label: "Yes, continue" },
      { key: "n", label: "No, stop and check with me" },
    ];
  }

  // No options to read: only a typed reply is offered, never invented choices.
  return [];
}

function matchesCustomPattern(pattern: string, text: string): boolean {
  try {
    return new RegExp(pattern, "i").test(text);
  } catch {
    // Invalid user-supplied regex falls back to case-insensitive substring matching.
    return text.toLowerCase().includes(pattern.toLowerCase());
  }
}

function formatDurationMinutes(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`;
}

/**
 * Evaluate a coding terminal's `Needs you` interruption against the Bot's Guardrails and AutonomyLevel.
 * Guardrails are ALWAYS checked first and can NEVER be answered by delegation, regardless of AutonomyLevel.
 */
export function evaluateRunInterruption(
  input: EvaluateRunInterruptionInput,
): RunInterruptionDecision {
  const prompt = input.promptText.trim();
  const command = extractCommandExcerpt(prompt, input.actionCommand);

  // 1. Check all enabled guardrails first (strictly non-delegable under every AutonomyLevel).
  for (const rule of input.guardrails) {
    if (!rule.enabled) continue;

    if (rule.id === "merge_main") {
      if (MERGE_MAIN_PATTERNS.some((pattern) => pattern.test(prompt) || pattern.test(command))) {
        return {
          action: "guardrail",
          ruleId: rule.id,
          ruleLabel: rule.label,
          actionCommand: command,
          detail: rule.description,
        };
      }
    } else if (rule.id === "signin_2fa") {
      if (SIGNIN_2FA_PATTERNS.some((pattern) => pattern.test(prompt) || pattern.test(command))) {
        return {
          action: "guardrail",
          ruleId: rule.id,
          ruleLabel: rule.label,
          actionCommand: command,
          detail: rule.description,
        };
      }
    } else if (rule.id === "max_run_duration") {
      const limitMs = rule.maxDurationMs ?? DEFAULT_MAX_RUN_DURATION_MS;
      if (input.runElapsedMs >= limitMs) {
        return {
          action: "guardrail",
          ruleId: rule.id,
          ruleLabel: rule.label,
          actionCommand: `Continue task session past ${formatDurationMinutes(limitMs)} limit`,
          detail: `Elapsed ${formatDurationMinutes(input.runElapsedMs)} (limit ${formatDurationMinutes(limitMs)}).`,
        };
      }
    } else if (
      rule.pattern &&
      (matchesCustomPattern(rule.pattern, prompt) || matchesCustomPattern(rule.pattern, command))
    ) {
      return {
        action: "guardrail",
        ruleId: rule.id,
        ruleLabel: rule.label,
        actionCommand: command,
        detail: rule.description,
      };
    }
  }

  // 2. Apply AutonomyLevel for non-guardrail prompts.
  const options = input.options ?? extractQuickOptions(prompt);
  const question = { action: "question", prompt, options } as const;
  if (input.autonomyLevel === "ask_everything" || input.several) return question;
  // The agent's own first answer (`Yes`, or its question tool's first option) is what a delegated yes presses.
  const first = input.options?.find((option) => !option.typed && option.key !== "esc");
  const keys = first && (first.keys ?? keyOf(first.key));
  if (input.options && !keys) return question;
  const delegated = {
    action: "delegate",
    answer: first?.label ?? "yes",
    ...(keys && { keys }),
  } as const;

  if (input.autonomyLevel === "all_except_guardrails") {
    return {
      ...delegated,
      policyReason: "Autonomy level allows answering all non-guardrail questions.",
    };
  }

  // Default: `routine_questions` — delegate routine engineering confirmations, escalate ambiguous product/scope choices.
  const isNonRoutine = NON_ROUTINE_PRODUCT_PATTERNS.some((pattern) => pattern.test(prompt));
  const isRoutine =
    !isNonRoutine && ROUTINE_QUESTION_PATTERNS.some((pattern) => pattern.test(prompt));

  if (isRoutine) {
    return {
      ...delegated,
      policyReason: "Routine engineering confirmation within autonomy policy.",
    };
  }

  return question;
}

/** `key` as a key the terminal is pressed with, when it is one. */
function keyOf(key: string): readonly QuickReplySequenceKey[] | undefined {
  return isQuickReplySequenceKey(key) ? [key] : undefined;
}

/**
 * Create the open `@sigo/decision-protocol` registry for `@sigo/bots`, pre-registering
 * `question`, `guardrail`, `error`, `delivery` (SIGO-373), and `setting` (SIGO-376/377).
 */
export function createBotDecisionKindRegistry(): DecisionKindRegistry {
  const registry = createDecisionKindRegistry();

  registry.register(
    defineDecisionKind({
      kind: "question",
      payloadSchema: questionDecisionPayloadSchema,
      answerSchema: questionDecisionAnswerSchema,
      validateAnswer(payload, answer) {
        if (answer.kind === "option") {
          const valid = payload.options.some((opt) => opt.key === answer.optionKey);
          if (!valid) {
            return { ok: false, reason: `Unknown option key "${answer.optionKey}".` };
          }
        }
        if (answer.kind === "picks") {
          const questions = payload.questions ?? [];
          const valid =
            answer.picks.length === questions.length &&
            questions.every((question, index) => {
              const picked = answer.picks[index] ?? [];
              const keys = new Set(
                question.options.filter((opt) => !opt.typed).map((opt) => opt.key),
              );
              return (
                picked.length > 0 &&
                (question.multiple || picked.length === 1) &&
                picked.every((key) => keys.has(key))
              );
            });
          if (!valid) return { ok: false, reason: "Picks do not answer every question." };
        }
        return { ok: true };
      },
    }),
  );

  registry.register(
    defineDecisionKind({
      kind: "guardrail",
      payloadSchema: guardrailDecisionPayloadSchema,
      answerSchema: guardrailDecisionAnswerSchema,
    }),
  );

  registry.register(
    defineDecisionKind({
      kind: "error",
      payloadSchema: errorDecisionPayloadSchema,
      answerSchema: errorDecisionAnswerSchema,
    }),
  );

  registry.register(
    defineDecisionKind({
      kind: "delivery",
      payloadSchema: deliveryDecisionPayloadSchema,
      answerSchema: deliveryDecisionAnswerSchema,
    }),
  );

  registry.register(
    defineDecisionKind({
      kind: "setting",
      payloadSchema: settingDecisionPayloadSchema,
      answerSchema: settingDecisionAnswerSchema,
    }),
  );

  return registry;
}

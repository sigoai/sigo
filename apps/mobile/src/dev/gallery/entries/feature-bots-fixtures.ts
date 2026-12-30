import type { BotSummary } from "@sigo/bots/contract";
import type {
  CodingPlanReadiness,
  ModelCredentialSummary,
  ModelReadiness,
} from "@sigo/model-access/contract";

import { FIXED_NOW } from "../fixtures.ts";

export function codingPlan(
  id: CodingPlanReadiness["codingPlan"],
  displayName: string,
  readiness: Omit<ModelReadiness, "checkedAt">,
): CodingPlanReadiness {
  return {
    codingPlan: id,
    displayName,
    readiness: { ...readiness, checkedAt: FIXED_NOW },
  };
}

export const DEFAULT_PLANS: readonly CodingPlanReadiness[] = [
  codingPlan("claude-code", "Claude Code", {
    state: "sign_in_required",
    codingPlan: "claude-code",
    fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
  }),
  codingPlan("codex", "Codex", {
    state: "ready",
    codingPlan: "codex",
    fix: null,
  }),
  codingPlan("antigravity", "Antigravity", {
    state: "not_found",
    codingPlan: "antigravity",
    fix: {
      kind: "install",
      codingPlan: "antigravity",
      guideUrl: "https://antigravity.google/download",
    },
  }),
];

export const ANTHROPIC_OK_CREDENTIAL: ModelCredentialSummary = {
  id: "cred_anth_1",
  environmentId: "env_local",
  provider: "anthropic",
  mode: "byok_api",
  keyLast4: "4f2a",
  status: "ok",
  checkedAt: Date.UTC(2026, 11, 12),
  protocol: "anthropic-messages",
  createdAt: Date.UTC(2026, 11, 12),
  updatedAt: Date.UTC(2026, 11, 12),
};

export const ANTHROPIC_REJECTED_CREDENTIAL: ModelCredentialSummary = {
  ...ANTHROPIC_OK_CREDENTIAL,
  status: "invalid_key",
};

export function galleryBot(
  name: string,
  tone: BotSummary["avatar"]["tone"],
  overrides: Partial<BotSummary> = {},
): BotSummary {
  return {
    id: name,
    ownerConversationId: name,
    ownerConversationScope: "main",
    environmentId: "mac-mini",
    name,
    preset: "issue-to-pr",
    avatar: { seed: tone, tone },
    responsibility: "",
    runtime: "local",
    agentDriver: "claude-code",
    status: "active",
    createdAt: 0,
    updatedAt: 0,
    lastActivityAt: FIXED_NOW - 9 * 60_000,
    lastMessagePreview: "",
    lastMessageSeq: 1,
    readSeq: 1,
    unread: false,
    needsYouCount: 0,
    inProgressCount: 0,
    pausedAt: null,
    soulUpdatedAt: 0,
    soulUpdatedBy: "user",
    memoryUpdatedAt: 0,
    memoryUpdatedBy: "user",
    memoryNoteCount: 0,
    autonomyLevel: "answer_for_me",
    guardrails: [],
    ...overrides,
  };
}

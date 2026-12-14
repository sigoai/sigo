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

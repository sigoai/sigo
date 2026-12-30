import {
  formatQuotaResetSummary,
  pickRecommendedCodingCli,
  type CodingCliChoice,
  type DetectedCliAgent,
  type QuotaWindowState,
} from "../contract.ts";

export interface DetectedAgentOption {
  readonly id: CodingCliChoice;
  readonly label: string;
  readonly detected: boolean;
  readonly note: string;
  readonly version?: string | undefined;
}

/** Build ordered coding agent choices for `DeskBotNew` (detected local subscriptions first). */
export function buildDetectedAgentOptions(
  detectedClis: readonly DetectedCliAgent[],
): readonly DetectedAgentOption[] {
  const byId = new Map(detectedClis.map((cli) => [cli.id, cli]));
  const options: DetectedAgentOption[] = [];

  for (const id of ["claude-code", "codex", "antigravity"] as const) {
    const cli = byId.get(id);
    const label =
      cli?.displayName ??
      (id === "claude-code" ? "Claude Code" : id === "codex" ? "Codex" : "Antigravity");
    const detected = cli?.detected === true;
    options.push({
      id,
      label,
      detected,
      note: detected
        ? "Detected locally · uses your own subscription"
        : "Not detected locally · install CLI to use your subscription",
      ...(cli?.version !== undefined && { version: cli.version }),
    });
  }

  options.push({
    id: "opencode",
    label: "OpenCode",
    detected: false,
    note: "Uses configured provider credentials",
  });

  // Keep detected local agents first while preserving canonical order within each group.
  return options.sort((a, b) => Number(b.detected) - Number(a.detected));
}

/** Select the initial agent choice for `DeskBotNew` from live host detection results. */
export function defaultAgentOptionId(detectedClis: readonly DetectedCliAgent[]): CodingCliChoice {
  return pickRecommendedCodingCli(detectedClis);
}

/** Project active exhausted quota windows into concise display rows for settings and banners. */
export function summarizeExhaustedQuotaWindows(
  windows: readonly QuotaWindowState[],
  now: number = Date.now(),
): readonly {
  readonly subscriptionKey: string;
  readonly resetSummary: string;
  readonly affectedBotCount: number;
  readonly queuedCount: number;
  readonly reason: string;
}[] {
  return windows
    .filter((window) => window.status === "exhausted")
    .map((window) => ({
      subscriptionKey: window.subscriptionKey,
      resetSummary: formatQuotaResetSummary(window.resetsAt, now),
      affectedBotCount: window.affectedBotIds.length,
      queuedCount: window.queuedCount,
      reason: window.reason ?? "Subscription quota limit reached",
    }));
}

export * from "./add-provider-copy.ts";
export * from "./add-provider-flow.ts";
export * from "./bot-model-choice.ts";
export * from "./bot-model-values.ts";
export * from "./bot-sees-images.ts";
export * from "./model-groups.ts";
export * from "./provider-marks.ts";
export * from "./queries.ts";
export * from "./readiness-copy.ts";
export * from "./use-add-provider-flow.ts";
export * from "./use-computer-models.ts";

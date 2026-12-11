import type { ModelReadiness, ModelReadinessFix, ModelReadinessState } from "../contract.ts";

/** Semantic tone of a readiness dot (decision 0119); clients map it to design tokens. */
export type ReadinessTone = "done" | "attention" | "absent" | "danger";

const LABELS: Readonly<Record<ModelReadinessState, string>> = {
  ready: "Ready",
  no_model: "No model",
  not_found: "Not found",
  sign_in_required: "Sign in required",
  limit_reached: "Limit reached",
  credential_rejected: "Key rejected",
};

function defaultFormatTime(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** The readiness label shown in Bot settings rows and the Bot header (decision 0119). */
export function readinessLabel(
  readiness: ModelReadiness,
  formatTime: (epochMs: number) => string = defaultFormatTime,
): string {
  const label = LABELS[readiness.state];
  if (readiness.fix?.kind === "wait_for_reset" && readiness.fix.resetsAt !== null) {
    return `${label} · resets ${formatTime(readiness.fix.resetsAt)}`;
  }
  return label;
}

export function readinessTone(state: ModelReadinessState): ReadinessTone {
  switch (state) {
    case "ready":
      return "done";
    case "not_found":
      return "absent";
    case "credential_rejected":
      return "danger";
    default:
      return "attention";
  }
}

/** The small fix button a settings row offers, if any. */
export function readinessAction(fix: ModelReadinessFix | null): string | undefined {
  switch (fix?.kind) {
    case "install":
      return "Install guide";
    case "sign_in":
      return "Sign in";
    case "replace_key":
      return "Replace key";
    default:
      return undefined;
  }
}

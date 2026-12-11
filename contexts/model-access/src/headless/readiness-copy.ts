import {
  CODING_PLAN_SETUP,
  type ModelReadiness,
  type ModelReadinessFix,
  type ModelReadinessState,
} from "../contract.ts";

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

/** What a fix card button does; clients map each kind to their own navigation. */
export type ReadinessFixActionKind =
  | "open_model_settings"
  | "install_guide"
  | "sign_in"
  | "replace_key";

export interface ReadinessFixAction {
  readonly kind: ReadinessFixActionKind;
  readonly label: string;
  readonly primary: boolean;
}

/** The fix card shown in the composer position while readiness is not `Ready` (decision 0119). */
export interface ReadinessFixCopy {
  readonly title: string;
  readonly body: string;
  /** A command to show with Copy (the agent's install command). */
  readonly command?: string;
  /** A quiet note beside the actions (the reset time of a reached limit). */
  readonly note?: string;
  readonly actions: readonly ReadinessFixAction[];
}

export interface ReadinessFixContext {
  readonly botName: string;
  /** Where the Bot runs, as a sentence object: `the cloud computer`, `this computer`, `MacBook Pro`. */
  readonly computerName: string;
  /** Display name of the API key or custom endpoint provider, for `Key rejected`. */
  readonly providerName?: string | undefined;
  readonly formatTime?: ((epochMs: number) => string) | undefined;
  /** Phone copy: shorter bodies, and `Other model` when two buttons share a row. */
  readonly compact?: boolean | undefined;
}

function planName(readiness: ModelReadiness): string {
  const fix = readiness.fix;
  const plan =
    fix?.kind === "install" || fix?.kind === "sign_in" ? fix.codingPlan : readiness.codingPlan;
  return plan ? CODING_PLAN_SETUP[plan].displayName : "Your coding plan";
}

/** Fix card copy for a readiness, or `undefined` while it is `Ready`. */
export function readinessFixCopy(
  readiness: ModelReadiness,
  context: ReadinessFixContext,
): ReadinessFixCopy | undefined {
  const { botName, computerName, compact = false } = context;
  const formatTime = context.formatTime ?? defaultFormatTime;
  const plan = planName(readiness);
  const fix = readiness.fix;
  const otherModel = (primary: boolean): ReadinessFixAction => ({
    kind: "open_model_settings",
    label: compact && !primary ? "Other model" : "Choose another model",
    primary,
  });
  switch (readiness.state) {
    case "ready":
      return undefined;
    case "no_model":
      return {
        title: `${botName} has no model yet`,
        body: compact
          ? `No coding plan is ready on ${computerName}. Sign in to one, or add an API key.`
          : `No coding plan is ready on ${computerName}. Sign in to one, or add an API key, and ${botName} can answer.`,
        actions: [{ kind: "open_model_settings", label: "Open model settings", primary: true }],
      };
    case "not_found":
      return {
        title: compact ? `${plan} is not installed` : `${plan} is not installed on ${computerName}`,
        body: compact
          ? `Install it on ${computerName}. Sigo notices on its own.`
          : "Install it, then come back. Sigo notices on its own; there is nothing to rescan.",
        ...(fix?.kind === "install" && fix.command !== undefined && { command: fix.command }),
        actions: [
          otherModel(false),
          { kind: "install_guide", label: "Install guide", primary: true },
        ],
      };
    case "sign_in_required": {
      const command = fix?.kind === "sign_in" ? fix.command : "its login command";
      const opens = `Sign in opens a terminal on ${computerName} running ${command}.`;
      return {
        title: `${plan} needs you to sign in`,
        body: compact ? opens : `${opens} ${botName} is ready as soon as it finishes.`,
        actions: [otherModel(false), { kind: "sign_in", label: "Sign in", primary: true }],
      };
    }
    case "limit_reached": {
      const resetsAt = fix?.kind === "wait_for_reset" ? fix.resetsAt : null;
      const time = resetsAt === null ? undefined : formatTime(resetsAt);
      return {
        title: time ? `${plan} limit reached until ${time}` : `${plan} limit reached`,
        body:
          compact || !time
            ? `Wait until your plan resets, or switch ${botName} to another model now.`
            : `Your ${plan} plan resets at ${time}. Wait until then, or switch ${botName} to another model now.`,
        ...(time !== undefined && !compact && { note: `Resets at ${time}` }),
        actions: [otherModel(true)],
      };
    }
    case "credential_rejected":
      return {
        title: `${context.providerName ?? "The provider"} rejected ${botName}'s API key`,
        body: compact
          ? "The key may have been revoked or expired."
          : "The key may have been revoked or expired. Replace it to keep going.",
        actions: [otherModel(false), { kind: "replace_key", label: "Replace key", primary: true }],
      };
  }
}

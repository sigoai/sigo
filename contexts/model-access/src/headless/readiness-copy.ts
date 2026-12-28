import {
  CODING_PLAN_SETUP,
  type ModelReadiness,
  type ModelReadinessFix,
  type ModelReadinessState,
} from "../contract.ts";

/** Semantic tone of a readiness dot (decision 0122); clients map it to design tokens. */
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

/** The readiness label shown in Bot settings rows and the Bot header (decision 0122). */
export function readinessLabel(
  readiness: ModelReadiness,
  formatTime: (epochMs: number) => string = defaultFormatTime,
): string {
  if (readiness.fix?.kind === "add_credit") {
    return "Out of credit";
  }
  const label = LABELS[readiness.state];
  if (readiness.fix?.kind === "wait_for_reset" && readiness.fix.resetsAt !== null) {
    return `${label} · resets ${formatTime(readiness.fix.resetsAt)}`;
  }
  return label;
}

/** Dot style per readiness tone, in design token classes both clients share (decision 0122). */
export const READINESS_DOT_CLASSES: Readonly<Record<ReadinessTone, string>> = {
  done: "bg-status-done",
  attention: "bg-status-attention",
  absent: "border border-fg-subtle",
  danger: "bg-danger",
};

/** The three Bot model types in Bot settings: a coding plan, an API key, or a custom endpoint. */
export type BotModelType = "plan" | "byok_api" | "custom_https";

/** The Bot model type a saved selection's mode belongs to. */
export function botModelTypeOf(mode: string | undefined): BotModelType {
  return mode === "byok_api" || mode === "custom_https" ? mode : "plan";
}

/** Where a Bot runs, as a sentence object (`Sign in opens a terminal on ...`). */
export function botComputerName(runtime: "local" | "cloud" | undefined): string {
  return runtime === "cloud" ? "the cloud computer" : "this computer";
}

/** How long ago readiness was checked, for the `Checked on ... ago` footnote. */
export function readinessCheckedNote(checkedAt: number | null, now: number): string {
  if (checkedAt === null) return "not checked yet";
  const minutes = Math.floor(Math.max(0, now - checkedAt) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.floor(minutes / 60)} h ago`;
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
    case "add_credit":
      return "Add credit";
    default:
      return undefined;
  }
}

/** What a fix card button does; clients map each kind to their own navigation. */
export type ReadinessFixActionKind =
  | "open_model_settings"
  | "install_guide"
  | "sign_in"
  | "replace_key"
  | "add_credit";

export interface ReadinessFixAction {
  readonly kind: ReadinessFixActionKind;
  readonly label: string;
  readonly primary: boolean;
  /** External destination URL when the action opens a provider page (for example `Add credit`). */
  readonly href?: string | undefined;
}

/** The fix card shown in the composer position while readiness is not `Ready` (decision 0122). */
export interface ReadinessFixCopy {
  readonly title: string;
  readonly body: string;
  readonly actions: readonly ReadinessFixAction[];
}

export interface ReadinessFixContext {
  readonly botName: string;
  /** Where the Bot runs, as a sentence object: `the cloud computer`, `this computer`, `MacBook Pro`. */
  readonly computerName: string;
  /** Display name of the API key or custom endpoint provider, for `Key rejected`. */
  readonly providerName?: string | undefined;
  readonly formatTime?: ((epochMs: number) => string) | undefined;
}

function planName(readiness: ModelReadiness): string | undefined {
  const fix = readiness.fix;
  const plan =
    fix?.kind === "install" || fix?.kind === "sign_in" ? fix.codingPlan : readiness.codingPlan;
  return plan && CODING_PLAN_SETUP[plan].displayName;
}

function otherModel(primary: boolean): ReadinessFixAction {
  return { kind: "open_model_settings", label: "Use another model", primary };
}

/** Fix card copy for a readiness, or `undefined` while it is `Ready`. */
export function readinessFixCopy(
  readiness: ModelReadiness,
  context: ReadinessFixContext,
): ReadinessFixCopy | undefined {
  const { botName, computerName } = context;
  const formatTime = context.formatTime ?? defaultFormatTime;
  const named = planName(readiness);
  const plan = named ?? "Your coding plan";
  const fix = readiness.fix;
  switch (readiness.state) {
    case "ready":
      return undefined;
    case "no_model":
      return {
        title: `${botName} needs a model`,
        body: "Use a plan you already pay for, or paste a key.",
        actions: [{ kind: "open_model_settings", label: "Choose a model", primary: true }],
      };
    case "not_found":
      return {
        title: `${plan} is not on ${computerName} yet`,
        body: `${botName} goes on by itself once it is installed.`,
        actions: [
          otherModel(false),
          { kind: "install_guide", label: "Install guide", primary: true },
        ],
      };
    case "sign_in_required":
      return {
        title: `${plan} needs you to sign in`,
        body: `${botName} goes on as soon as you are signed in.`,
        actions: [otherModel(false), { kind: "sign_in", label: "Sign in", primary: true }],
      };
    case "limit_reached": {
      if (fix?.kind === "add_credit") {
        const providerName = context.providerName ?? fix.providerName ?? "Your provider";
        const title = `${providerName} has no credit left`;
        const { billingUrl } = fix;
        if (billingUrl === undefined)
          return {
            title,
            body: `${botName} goes on with more credit, or now with another model.`,
            actions: [otherModel(true)],
          };
        return {
          title,
          body: `${botName} goes on when you add some there, or now with another model.`,
          actions: [
            otherModel(false),
            { kind: "add_credit", label: "Add credit", primary: true, href: billingUrl },
          ],
        };
      }
      const resetsAt = fix?.kind === "wait_for_reset" ? fix.resetsAt : null;
      const until = resetsAt === null ? "for now" : `until ${formatTime(resetsAt)}`;
      return {
        title: `${named ? `Your ${named} plan` : plan} is used up ${until}`,
        body: `${botName} goes on then, or now with another model.`,
        actions: [otherModel(true)],
      };
    }
    case "credential_rejected":
      return {
        title: `${context.providerName ?? "The provider"} rejected the key`,
        body: `${botName} goes on as soon as it has a new one.`,
        actions: [otherModel(false), { kind: "replace_key", label: "Replace key", primary: true }],
      };
  }
}

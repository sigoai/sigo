import { DegradedCapabilityCode } from "@sigo/daemon-protocol";
import type {
  DaemonDegradedModule,
  DaemonStartupFailure,
  DaemonUnavailableReason,
  DesktopDaemonState,
} from "@sigo/environment/contract";
import { z } from "zod";

// State of "This computer" in Settings (DeskComputerService, decision 0152), from the managed computer service and
// Desktop's Host daemon connection. React-free.

export const computerServiceSchema = z.object({
  status: z.enum(["running", "offline", "starting", "attention", "removed"]),
  serving: z.boolean(),
  busy: z.boolean(),
});
export type ComputerService = z.infer<typeof computerServiceSchema>;

export type ComputerServiceState =
  | { readonly kind: "running" | "starting" | "updating" | "removed" }
  | { readonly kind: "offline"; readonly failure?: DaemonStartupFailure }
  | {
      readonly kind: "attention";
      readonly failure?: DaemonStartupFailure;
      readonly reason?: DaemonUnavailableReason;
    }
  | { readonly kind: "update-desktop" | "update-computer"; readonly version?: string };

function attentionState(daemon: DesktopDaemonState | undefined): ComputerServiceState {
  if (daemon?.status === "incompatible")
    return {
      kind: daemon.updateTarget === "client" ? "update-desktop" : "update-computer",
      ...(daemon.daemonVersion && { version: daemon.daemonVersion }),
    };
  if (daemon?.status !== "unavailable") return { kind: "attention" };
  return {
    kind: "attention",
    reason: daemon.reason,
    ...(daemon.startupHealth && { failure: daemon.startupHealth }),
  };
}

function offlineState(daemon: DesktopDaemonState | undefined): ComputerServiceState {
  return {
    kind: "offline",
    ...(daemon?.status === "paused" && daemon.startupHealth && { failure: daemon.startupHealth }),
  };
}

/** `service` is null when no managed service exists; the connection alone then tells the state. */
export function computerServiceState(
  service: ComputerService | null,
  daemon: DesktopDaemonState | undefined,
): ComputerServiceState {
  if (service) {
    if (service.status === "attention")
      return service.serving ? { kind: "attention" } : attentionState(daemon);
    if (service.status === "offline") return offlineState(daemon);
    if (service.status === "starting" && daemon?.status === "incompatible")
      return { kind: "updating" };
    return { kind: service.status };
  }
  switch (daemon?.status) {
    case "connecting":
      return { kind: "starting" };
    case "paused":
      return offlineState(daemon);
    case "unavailable":
    case "incompatible":
      return attentionState(daemon);
    default:
      return { kind: "running" };
  }
}

/** Names of Host daemon modules. Other modules, such as those of a newer Host daemon, show their own ID. */
const MODULE_NAMES: ReadonlyMap<string, string> = new Map([
  ["access_store", "Trusted devices"],
  ["bots_store", "Bots"],
  ["chat-apps_store", "Chat apps"],
  ["connectors_store", "Connectors"],
  ["core", "Local core"],
  ["daemon_store", "Sigo data on this computer"],
  ["environment_store", "Account link"],
  ["explainer_outbox", "Explainers"],
  ["inbox_marks", "Inbox"],
  ["model-access_store", "Models"],
  ["notifications_store", "Notifications"],
  ["relay", "Access from other devices"],
  ["routines_store", "Routines"],
  ["runtime_host", "Bot runtime"],
  ["skills_store", "Skills"],
  ["tasks_store", "Tasks"],
  ["workspace_replica", "Offline Workspaces"],
]);

export function moduleName(module: string): string {
  return module.startsWith("connector:")
    ? "Connected service"
    : (MODULE_NAMES.get(module) ?? module);
}

/** Same stable codes as `sigo doctor`: the Protobuf enum names in lowercase. */
const CODE_NAMES: ReadonlyMap<number, string> = new Map(
  Object.entries(DegradedCapabilityCode)
    .filter(([name]) => name !== "UNSPECIFIED")
    .map(([name, code]) => [code, name.toLowerCase()]),
);

export function degradedCodeName(code: number): string {
  return CODE_NAMES.get(code) ?? "degraded";
}

/** A recovery action is a shell command or a sentence. Like `sigo doctor`, an empty one points at the logs. */
export function recoveryStep({ recoveryAction }: DaemonDegradedModule): {
  readonly text: string;
  readonly command: boolean;
} {
  const text = recoveryAction || "sigo daemon logs";
  return { text, command: /^(?:sigo|hc|rm) /.test(text) };
}

export function failureTitle({ version, consecutiveFailures }: DaemonStartupFailure): string {
  const times = consecutiveFailures > 1 ? ` ${consecutiveFailures} times` : "";
  return `Sigo ${version} failed to start${times}`;
}

/** Plain text for a bug report. */
export function failureDetails(failure: DaemonStartupFailure): string {
  const code = failure.code ? ` [${failure.code}]` : "";
  const last = new Date(failure.lastFailureAt).toISOString();
  return `${failureTitle(failure)}${code}: ${failure.message} Last failure: ${last}`;
}

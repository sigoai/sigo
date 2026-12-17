import type {
  DaemonDegradedModule,
  DaemonStartupFailure,
  DaemonUnavailableReason,
} from "@sigo/environment/contract";
import type { ReactNode } from "react";

import {
  Button,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  StatusDot,
  useCopied,
} from "../../ui/index.ts";
import {
  degradedCodeName,
  failureDetails,
  failureTitle,
  moduleName,
  recoveryStep,
  type ComputerServiceState,
} from "./computer-service.ts";

// Presentation of "This computer" (DeskComputerService, decisions 0143 and 0152): one status row with its one action,
// then a quiet row for the last failed start or for each degraded module.

export type ComputerServiceAction = "start" | "stop" | "update-desktop";

export interface ComputerServiceViewProps {
  readonly state: ComputerServiceState;
  /** Whether a managed service exists, so Desktop can stop and update it. */
  readonly managed: boolean;
  readonly serving: boolean;
  readonly degraded?: readonly DaemonDegradedModule[];
  /** Replaces the running copy, e.g. when the CLI runs the service. */
  readonly running?: { readonly title: string; readonly detail: string };
  readonly busy?: boolean;
  /** The last action did not succeed. */
  readonly failed?: boolean;
  /** Label of the Desktop update action; undefined when this copy cannot update itself. */
  readonly updateLabel?: string | undefined;
  readonly onAction: (action: ComputerServiceAction) => void;
  readonly onCopy: (text: string) => Promise<boolean>;
}

const UNAVAILABLE_DETAIL: Readonly<Record<DaemonUnavailableReason, string>> = {
  not_running: "Try again to restore access from your other devices.",
  refused: "Try again to restore access from your other devices.",
  unsafe_socket:
    "Desktop did not connect because the service's socket is not private to your user account.",
  failed: "The service is running but did not answer. Try again to reconnect.",
};

interface StatusCopy {
  readonly title: string;
  readonly detail: ReactNode;
}

function statusCopy(props: ComputerServiceViewProps): StatusCopy {
  const { state, managed, degraded = [], running, updateLabel } = props;
  switch (state.kind) {
    case "running":
      return {
        title: running?.title ?? "Computer service is running",
        detail:
          running?.detail ??
          (degraded.length > 0
            ? "Some features need attention. Everything else keeps working."
            : "Sigo stays running on this computer after you quit the app."),
      };
    case "starting":
      return {
        title: "Starting computer service",
        detail: "Other devices can connect once the service is ready.",
      };
    case "updating":
      return {
        title: "Updating this computer",
        detail: "Installing the computer service that matches this version of Desktop.",
      };
    case "offline":
      return {
        title: "Computer offline",
        detail: "Other devices cannot connect until you go online.",
      };
    case "removed":
      return {
        title: "Computer service removed",
        detail: "The background service and its system registration were removed.",
      };
    case "attention":
      return {
        title: "Computer service needs attention",
        detail: state.failure
          ? "Sigo could not start on this computer. Go online to try again."
          : UNAVAILABLE_DETAIL[state.reason ?? "not_running"],
      };
    case "update-desktop":
      return {
        title: "Desktop needs an update",
        detail: `The computer service${state.version ? ` is version ${state.version} and` : ""} needs a newer Desktop. ${
          updateLabel ? "Update Desktop to connect." : "Install the latest Desktop to connect."
        }`,
      };
    case "update-computer": {
      const problem = `The computer service${state.version ? ` is version ${state.version} and` : ""} is too old for this Desktop.`;
      return {
        title: "This computer needs an update",
        detail: managed ? (
          problem
        ) : (
          <>
            {problem} Run <Code>sigo update</Code> in a terminal, then try again.
          </>
        ),
      };
    }
  }
}

function statusAction({
  state,
  managed,
  serving,
  updateLabel,
}: ComputerServiceViewProps):
  | { readonly label: string; readonly action: ComputerServiceAction; readonly accent: boolean }
  | undefined {
  switch (state.kind) {
    case "starting":
    case "updating":
      return undefined;
    case "update-desktop":
      return updateLabel
        ? { label: updateLabel, action: "update-desktop", accent: true }
        : undefined;
    case "update-computer":
      return {
        label: managed ? "Update this computer" : "Try again",
        action: "start",
        accent: true,
      };
    default:
      if (serving)
        return managed ? { label: "Go offline", action: "stop", accent: false } : undefined;
      // Going online again after attention or removal is the fix, so it is the accent action.
      return { label: "Go online", action: "start", accent: state.kind !== "offline" };
  }
}

const ATTENTION: ReadonlySet<ComputerServiceState["kind"]> = new Set([
  "attention",
  "update-desktop",
  "update-computer",
]);

export function ComputerServiceView(props: ComputerServiceViewProps) {
  const { state, degraded = [], busy = false, failed = false, onAction, onCopy } = props;
  const { title, detail } = statusCopy(props);
  const action = statusAction(props);
  return (
    <SettingsSection title="This computer" data-state={state.kind}>
      <SettingsGroup>
        <SettingsRow
          role="status"
          label={
            ATTENTION.has(state.kind) ? (
              <span className="text-status-attention">{title}</span>
            ) : (
              title
            )
          }
          description={
            failed ? (
              <span className="text-danger">Could not make that change. Please try again.</span>
            ) : (
              detail
            )
          }
        >
          {action && (
            <Button
              type="button"
              size="small"
              variant={action.accent ? "accent" : "secondary"}
              disabled={busy}
              onClick={() => onAction(action.action)}
            >
              {action.label}
            </Button>
          )}
        </SettingsRow>
        {(state.kind === "attention" || state.kind === "offline") && state.failure && (
          <StartupFailureRow failure={state.failure} onCopy={onCopy} />
        )}
        {state.kind === "running" && degraded.length > 0 && (
          <div role="list" aria-label="Features that need attention" className="flex flex-col">
            {degraded.map((item) => (
              <DegradedModuleRow key={item.module} item={item} onCopy={onCopy} />
            ))}
          </div>
        )}
      </SettingsGroup>
    </SettingsSection>
  );
}

function Code({ children }: { children: ReactNode }) {
  return <code className="font-mono wrap-anywhere text-fg">{children}</code>;
}

function CopyButton({
  label,
  text,
  onCopy,
}: {
  label: string;
  text: string;
  onCopy: ComputerServiceViewProps["onCopy"];
}) {
  const [copied, copy] = useCopied();
  return (
    <Button
      type="button"
      size="small"
      variant="ghost"
      className="text-fg-muted"
      onClick={() => copy(() => onCopy(text))}
    >
      {copied ? "Copied" : label}
    </Button>
  );
}

function StartupFailureRow({
  failure,
  onCopy,
}: {
  failure: DaemonStartupFailure;
  onCopy: ComputerServiceViewProps["onCopy"];
}) {
  const last = new Date(failure.lastFailureAt);
  return (
    <SettingsRow
      data-slot="computer-startup-failure"
      label={failureTitle(failure)}
      description={
        <span className="flex flex-col gap-1">
          <span className="break-words">{failure.message}</span>
          <span className="flex flex-wrap gap-x-2">
            {failure.code && <Code>{failure.code}</Code>}
            <span>
              Last failure{" "}
              <time dateTime={last.toISOString()}>
                {last.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
              </time>
            </span>
          </span>
        </span>
      }
    >
      <CopyButton label="Copy details" text={failureDetails(failure)} onCopy={onCopy} />
    </SettingsRow>
  );
}

function DegradedModuleRow({
  item,
  onCopy,
}: {
  item: DaemonDegradedModule;
  onCopy: ComputerServiceViewProps["onCopy"];
}) {
  const name = moduleName(item.module);
  const step = recoveryStep(item);
  return (
    <SettingsRow
      role="listitem"
      aria-label={name}
      data-module={item.module}
      // Rows of this nested list all follow the status row, so the first one needs its divider too.
      className="mx-3 border-t border-line-hair px-0"
      label={
        <span className="flex items-center gap-2">
          <StatusDot variant="dot" status="attention" />
          {name}
        </span>
      }
      description={
        <span className="flex flex-col gap-1">
          <span className="break-words">{item.message}</span>
          <span className="flex flex-wrap gap-x-2">
            <Code>{degradedCodeName(item.code)}</Code>
            {step.command ? (
              <span>
                Run <Code>{step.text}</Code>
              </span>
            ) : (
              <span>{step.text}</span>
            )}
          </span>
        </span>
      }
    >
      {step.command && <CopyButton label="Copy command" text={step.text} onCopy={onCopy} />}
    </SettingsRow>
  );
}

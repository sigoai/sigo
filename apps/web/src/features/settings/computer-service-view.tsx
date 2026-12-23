import type {
  DaemonDegradedModule,
  DaemonStartupFailure,
  DaemonUnavailableReason,
} from "@sigo/environment/contract";
import type { ReactNode } from "react";

import {
  Button,
  cn,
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

// Presentation of "This computer" (DeskComputerService, decisions 0152, 0164 and 0165): one status row with its one action,
// then a quiet row for the last failed start or for each degraded module, then any rows the host adds (Start at login).
// The title is the Computer's state in a few words, after a dot; copy never names the service behind it (GLOSSARY: Host daemon).

export type ComputerServiceAction = "start" | "stop" | "update-desktop";

export interface ComputerServiceViewProps {
  readonly state: ComputerServiceState;
  /** Whether a managed service exists, so Desktop can stop and update it. */
  readonly managed: boolean;
  readonly serving: boolean;
  readonly degraded?: readonly DaemonDegradedModule[];
  /** Replaces the running second line, e.g. when the CLI keeps this computer online. */
  readonly running?: { readonly detail: string };
  readonly busy?: boolean;
  /** The last action did not succeed. */
  readonly failed?: boolean;
  /** Label of the Desktop update action; undefined when this copy cannot update itself. */
  readonly updateLabel?: string | undefined;
  readonly onAction: (action: ComputerServiceAction) => void;
  readonly onCopy: (text: string) => Promise<boolean>;
  /** Rows after the status and its explanation, such as Start at login. */
  readonly children?: ReactNode;
}

const TRY_AGAIN = "Your other devices can't reach it. Go online to try again";

const UNAVAILABLE_DETAIL: Readonly<Record<DaemonUnavailableReason, string>> = {
  not_running: TRY_AGAIN,
  refused: TRY_AGAIN,
  unsafe_socket: "Desktop didn't connect because Sigo's socket isn't private to your user account",
  failed: "Sigo is running here but didn't answer. Go online to reconnect",
};

interface StatusCopy {
  readonly title: string;
  readonly detail: ReactNode;
}

function statusCopy(props: ComputerServiceViewProps): StatusCopy {
  const { state, managed, degraded = [], running, updateLabel } = props;
  switch (state.kind) {
    case "running":
      return degraded.length > 0
        ? {
            title: "Online, with problems",
            detail: "Some features need attention. Everything else keeps working",
          }
        : {
            title: "Online",
            detail: running?.detail ?? "Your other devices can reach it, even after you quit Sigo",
          };
    case "starting":
      return { title: "Going online", detail: "Your other devices can connect once it's ready" };
    case "updating":
      return { title: "Updating", detail: "Bringing it up to date with this Desktop" };
    case "offline":
      return { title: "Offline", detail: "Your other devices can't reach it until you go online" };
    case "removed":
      return {
        title: "Removed",
        detail: "It no longer runs in the background. Go online to set it up again",
      };
    case "attention":
      return state.failure
        ? {
            title: "Can't start",
            detail: "Sigo couldn't start on this computer. Go online to try again",
          }
        : {
            title: "Can't go online",
            detail: UNAVAILABLE_DETAIL[state.reason ?? "not_running"],
          };
    case "update-desktop":
      return {
        title: "Desktop needs an update",
        detail: `This computer runs ${state.version ? `Sigo ${state.version}` : "a newer Sigo"}, which needs a newer Desktop${
          updateLabel ? "" : ". Install the latest Desktop to connect"
        }`,
      };
    case "update-computer": {
      const problem = `This computer runs ${state.version ? `Sigo ${state.version}` : "an older Sigo"}, which is too old for this Desktop`;
      return {
        title: "Needs an update",
        detail: managed ? (
          problem
        ) : (
          <>
            {problem}. Update it with <Code>sigo update</Code> in a terminal, then try again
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

/** Green when online, attention when something needs you, hollow while off or in progress (decision 0165). */
function StateDot({ state, degraded }: { state: ComputerServiceState; degraded: boolean }) {
  if (state.kind === "running" || ATTENTION.has(state.kind))
    return (
      <StatusDot
        variant="dot"
        status={state.kind === "running" && !degraded ? "done" : "attention"}
      />
    );
  return (
    <span
      aria-hidden="true"
      data-slot="status-dot"
      className="size-1.5 flex-none rounded-capsule ring-1 ring-fg-subtle ring-inset"
    />
  );
}

export function ComputerServiceView(props: ComputerServiceViewProps) {
  const { state, degraded = [], busy = false, failed = false, onAction, onCopy, children } = props;
  const { title, detail } = statusCopy(props);
  const action = statusAction(props);
  return (
    <SettingsSection title="This computer" data-state={state.kind}>
      <SettingsGroup>
        <SettingsRow
          role="status"
          label={
            <span
              className={cn(
                "flex items-center gap-2",
                ATTENTION.has(state.kind) && "text-status-attention",
              )}
            >
              <StateDot state={state} degraded={degraded.length > 0} />
              {title}
            </span>
          }
          description={
            failed ? (
              <span className="text-danger">Couldn't make that change. Try again</span>
            ) : (
              detail
            )
          }
        >
          {action && (
            <Button
              type="button"
              size="small"
              variant={action.accent ? "primary" : "secondary"}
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
        {children}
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

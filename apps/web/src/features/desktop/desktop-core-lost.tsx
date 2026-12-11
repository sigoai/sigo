import type {
  CoreLogEntry,
  CoreLogOutcome,
  CoreLogScope,
  CoreLogStage,
} from "@sigo/environment/contract";
import { AlertTriangle } from "lucide-react";
import { useState } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Skeleton,
} from "../../ui/index.ts";
import { useCoreLog, useLocalCore } from "../environment/use-local-environment.ts";
import type { ReconnectSnapshot } from "../workbench/core-link.ts";
import { CorePicker, sourceSockets } from "./desktop-core.tsx";

// DeskStateCoreLost board: when the local core disconnects, a floating card overlays the top of the
// dimmed main area (input disabled), with actions, core-process guidance, and "View connection log".
// The sidebar remains usable (account and settings entry points). Shared between Desktop and local
// browser: candidates, core switching, and connection logs all come from the local Host daemon.

function retryText({ retries, secondsLeft }: ReconnectSnapshot) {
  if (secondsLeft === undefined) return "Reconnecting…";
  if (retries === 0) return `Reconnecting in ${secondsLeft} s`;
  return `Retried ${retries} ${retries === 1 ? "time" : "times"}, next in ${secondsLeft} s`;
}

/** Floating card showing unreachable sockets, reconnect countdown, recovery actions, and connection-log footer. */
export function DesktopCoreLost({
  reconnect,
  retrying,
  hasFrame,
  lastFrameAt,
  onRetry,
}: {
  reconnect: ReconnectSnapshot;
  retrying: boolean;
  /** True when a frame was rendered before disconnect (dimmed below the banner). */
  hasFrame: boolean;
  /** Timestamp (ms) of the last captured frame so the user can judge freshness. */
  lastFrameAt?: number | null | undefined;
  onRetry: () => void;
}) {
  const query = useLocalCore();
  const core = query.data;
  const [picking, setPicking] = useState(false);
  const sockets = core ? sourceSockets(core) : [];
  const explicit = core?.current.source.kind === "explicit";
  let detail = "No local herdr-core found. Run hc server start in a terminal first.";
  if (sockets.length) detail = `${sockets.join(", ")} is not responding`;
  if (explicit)
    detail += ". Core is set by HC_SOCKET; unset this environment variable before switching.";
  return (
    <section
      aria-label="Can't reach local core"
      data-slot="desktop-core-lost"
      data-scope="local_core"
      className="core-lost-banner pointer-events-auto absolute top-2 left-1/2 z-40 flex w-[min(35rem,calc(100%-2rem))] -translate-x-1/2 flex-col gap-3 rounded-card bg-surface-popover p-panel-p font-sans text-body text-fg shadow-lift"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle aria-hidden="true" className="mt-px size-4.5 flex-none text-danger" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span role="alert" className="flex flex-col gap-0.5">
            <span className="font-semibold text-fg">Can&apos;t reach local core</span>
            <span className="text-body-sm break-all text-fg-muted">{detail}</span>
          </span>
          <span className="text-body-sm text-fg-muted">{retryText(reconnect)}</span>
          {hasFrame && (
            <span className="text-body-sm text-fg-subtle">
              Below is the view from before the disconnect; input is disabled.
              {lastFrameAt ? ` Last frame captured at ${formatTime(lastFrameAt)}.` : ""}
            </span>
          )}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2 pl-7.5">
        <Button
          type="button"
          size="small"
          variant="accent"
          disabled={retrying}
          onClick={() => {
            onRetry();
            void query.refetch();
          }}
        >
          Retry
        </Button>
        {core && !explicit && (
          <Button type="button" size="small" variant="secondary" onClick={() => setPicking(true)}>
            Use another socket
          </Button>
        )}
        {core && !explicit && <CorePicker core={core} open={picking} onOpenChange={setPicking} />}
      </div>
      <DesktopCoreLostFooter />
    </section>
  );
}

/** Card footer explaining how to check core processes and open the connection log. */
export function DesktopCoreLostFooter() {
  const [open, setOpen] = useState(false);
  return (
    <div
      data-slot="desktop-core-lost-footer"
      className="flex flex-none items-baseline gap-3 border-t border-line-hair pt-3 text-body-sm text-fg-muted"
    >
      <span className="min-w-0 flex-1">
        Terminals run inside the core. If the core process itself has stopped, first check in a
        terminal with <code className="font-mono text-fg">hc ls</code> whether the terminal is still
        running.
      </span>
      <Button
        type="button"
        variant="link"
        size="small"
        className="h-auto p-0 font-normal"
        onClick={() => setOpen(true)}
      >
        View connection log
      </Button>
      <CoreLogDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}

const SCOPE_LABEL: Record<CoreLogScope, string> = {
  local_core: "Local core",
  companion: "Computer connection",
  terminal_host: "Terminal Host",
  machine_target: "Remote machine",
  pane: "Terminal pane",
};

const KIND_LABEL: Record<CoreLogEntry["kind"], string> = {
  connected: "Connected",
  unreachable: "Unreachable",
  selected: "Switched core",
  reconnecting: "Reconnecting",
  degraded: "Pending sync",
};

const STAGE_LABEL: Record<CoreLogStage, string> = {
  connect: "Connect",
  handshake: "Handshake",
  rpc: "RPC",
  heartbeat: "Heartbeat",
  close: "Close",
  identity: "Identity",
  select: "Select",
};

const OUTCOME_LABEL: Record<CoreLogOutcome, string> = {
  ok: "OK",
  recovered: "Recovered",
  failed: "Failed",
  reconnecting: "Reconnecting",
  stale: "Cached",
  suspended: "Suspended",
  probing: "Probing",
  identity_changed: "Identity changed",
  selected: "Selected",
};

const CODE_LABEL: Readonly<Record<string, string>> = {
  ok: "OK",
  timeout: "Timed out",
  closed: "Connection closed",
  connect_failed: "Connection failed",
  handshake_failed: "Handshake failed",
  protocol_error: "Protocol error",
  backpressure: "Backpressure limit exceeded",
  identity_changed: "Core identity changed",
  aborted: "Canceled",
  unavailable: "Unavailable",
  no_socket: "No local core socket found",
  power_suspend: "System sleep",
  power_resume: "System wake check",
  selected: "Switched",
  companion_exited: "Computer service stopped",
  holder_exited: "External computer service stopped",
  host_disconnected: "Terminal Host disconnected",
  restart_exhausted: "Restart limit reached",
};

/** Format a structured diagnostic log entry into a concise summary for the shell. */
export function formatCoreLogSummary(entry: CoreLogEntry): string {
  const parts: string[] = [];
  if (entry.detail && entry.detail !== "companion" && entry.detail !== "terminal_host") {
    parts.push(entry.detail);
  }
  if (entry.code && entry.code !== "ok" && entry.code !== "selected") {
    parts.push(CODE_LABEL[entry.code] ?? entry.code);
  }
  if (entry.attempt !== undefined && entry.attempt > 0) {
    parts.push(`Retry #${entry.attempt}`);
  }
  return parts.join(" · ");
}

function formatTime(at: number) {
  return new Date(at).toLocaleTimeString("en-US", { hour12: false });
}

function CoreLogDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const log = useCoreLog(open);
  const entries = log.data ? log.data.toReversed() : [];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="default" className="flex flex-col gap-4">
        <DialogTitle className="text-title font-semibold">Connection log</DialogTitle>
        <DialogDescription className="text-body text-fg-muted">
          Connection diagnostics for the local core, computer connection, and Terminal Host (newest
          first).
        </DialogDescription>
        {log.isPending && <Skeleton className="h-16 w-full" />}
        {log.isError && <p className="m-0 text-fg-muted">Could not read connection log.</p>}
        {log.data && entries.length === 0 && <p className="m-0 text-fg-muted">No entries yet.</p>}
        {entries.length > 0 && (
          <ol
            aria-label="Connection entries"
            className="m-0 flex max-h-80 list-none flex-col gap-1.5 overflow-auto p-0 font-mono text-body-sm"
          >
            {entries.map((entry) => {
              const summary = formatCoreLogSummary(entry);
              return (
                <li
                  key={`${entry.at}:${entry.scope ?? ""}:${entry.kind}:${entry.stage ?? ""}:${entry.code ?? ""}:${entry.attempt ?? ""}:${entry.detail}`}
                  data-scope={entry.scope}
                  data-stage={entry.stage}
                  data-code={entry.code}
                  data-outcome={entry.outcome}
                  className="flex flex-wrap gap-x-2.5 gap-y-0.5"
                >
                  <span className="flex-none text-fg-muted">{formatTime(entry.at)}</span>
                  {entry.scope && (
                    <span className="flex-none text-fg-muted">{SCOPE_LABEL[entry.scope]}</span>
                  )}
                  <span className="flex-none">{KIND_LABEL[entry.kind]}</span>
                  {entry.stage && (
                    <span className="flex-none text-fg-muted">[{STAGE_LABEL[entry.stage]}]</span>
                  )}
                  {entry.outcome && (
                    <span className="flex-none text-fg-muted">{OUTCOME_LABEL[entry.outcome]}</span>
                  )}
                  {entry.durationMs !== undefined && (
                    <span className="flex-none text-fg-muted">{`${entry.durationMs} ms`}</span>
                  )}
                  {summary && <span className="min-w-0 break-all text-fg-muted">{summary}</span>}
                </li>
              );
            })}
          </ol>
        )}
      </DialogContent>
    </Dialog>
  );
}

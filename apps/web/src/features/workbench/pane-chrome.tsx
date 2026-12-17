import type { ControlHolder, TerminalGrid } from "@sigo/terminals/contract";
import { Smartphone } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../ui/index.ts";
import {
  exitLabel,
  holderName,
  lostLabel,
  otherInputLabel,
  otherInputNoticeLabel,
  waitedLabel,
} from "./pane-status.ts";
import { runShortcut, useShortcutHint } from "./shortcuts.ts";
import { useNow } from "./use-now.ts";
import { useWorkbench } from "./workbench-context.ts";

// Pane card (PaneCard) header right-side items, banners, and bottom bars (PaneCard board, roadmap G3).

/**
 * Core's actual `cols x rows`: when Observing, this is the size set by the other party; when in
 * control, this is the size computed for this pane and accepted by core. Hidden in the pane title
 * bar to match Herdr App and retained for screen readers.
 */
export function PaneGrid({ grid }: { grid: TerminalGrid }) {
  return (
    <span
      data-slot="pane-grid"
      aria-label={`${grid.cols} columns, ${grid.rows} rows`}
      className="sr-only"
    >
      {grid.cols}×{grid.rows}
    </span>
  );
}

export type PaneConnection = "connecting" | "viewing" | "unavailable" | "closed" | "error";

/** "<Device> just typed" inline hint (DeskShell / PaneCard board: shown in the pane subtitle slot when another party typed recently). */
export function PaneOtherInput({ holder }: { holder: ControlHolder | undefined }) {
  const onThisComputer = useWorkbench().localEnvironmentId !== undefined;
  const label = otherInputLabel(holderName(holder, onThisComputer));
  return (
    <span data-slot="pane-other-input" title={label}>
      {label}
    </span>
  );
}

/** Trailing title bar caption for a connection state (the canvas title bar draws it; `PaneControl` renders the same text in the DOM). */
export function paneControlCaption(connection: PaneConnection): string | undefined {
  return connection === "connecting" ? "Opening…" : undefined;
}

/**
 * Pane connection status and reconnect action. The pane header displays other device input separately.
 */
export function PaneControl({
  connection,
  onRetry,
}: {
  connection: PaneConnection;
  onRetry: () => void;
}) {
  if (connection === "closed" || connection === "error")
    return (
      <Button type="button" variant="secondary" size="small" onClick={onRetry}>
        Reconnect terminal
      </Button>
    );
  if (connection === "unavailable") return null;
  const caption = paneControlCaption(connection);
  if (caption)
    return (
      <span role="status" data-chrome-paint="" className="text-caption text-fg-subtle">
        {caption}
      </span>
    );
  return null;
}

/** Attention bar at the bottom of a pane (PaneCard board, decision 0055): transparent fill, hairline top divider, "Waiting for reply · N min / N more needs you / Cmd+J Next". */
export function PaneAttentionBar({
  since,
  others,
  presented = true,
}: {
  since: number | null;
  others: number;
  presented?: boolean | undefined;
}) {
  const now = useNow(presented && since !== null);
  const desktop = useWorkbench().host;
  const nextHint = useShortcutHint("next-attention", desktop);
  const waited = waitedLabel(since, now);
  return (
    <div
      data-slot="pane-attention"
      className="flex h-8.5 flex-none items-center gap-2.5 border-t border-line-hair pr-2 pl-3.5 text-label font-medium text-status-attention"
    >
      <span>{waited ? `Waiting for reply · ${waited}` : "Waiting for reply"}</span>
      <span className="flex-1" />
      {others > 0 && (
        <span className="font-normal text-fg-muted">
          {others === 1 ? "1 more needs you" : `${others} more need you`}
        </span>
      )}
      {others > 0 && (
        <button
          type="button"
          data-slot="pane-next-button"
          title={nextHint ? `Next needs you (${nextHint})` : "Next needs you"}
          onClick={() => {
            runShortcut("next-attention");
          }}
          className="inline-flex h-5.5 cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-regular px-2.5 font-sans text-caption font-normal text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          Next
          {nextHint && <span className="text-fg-subtle">{nextHint}</span>}
        </button>
      )}
    </div>
  );
}

/** Quiet capsule action inside inset pane state bars (`PaneCard.dc.html` `barBtnQuiet`). */
const PANE_BAR_QUIET_CLASS = "font-normal text-fg-muted hover:text-fg";

/**
 * Other-input banner (DeskStatePanes "<Device> just typed in this terminal"): shown below the title
 * bar when another device types while this pane held input; dismissed when this computer types again
 * or after 10 seconds. No "Take back" button or shortcut hint.
 */
export function TakeoverBanner({
  holder,
  undelivered,
}: {
  holder: ControlHolder | undefined;
  /** Keypress that was not delivered during takeover; omitted if none. */
  undelivered?: string | undefined;
}) {
  const name = holderName(holder, useWorkbench().localEnvironmentId !== undefined);
  return (
    <div
      role="alert"
      data-slot="pane-takeover"
      className="m-1.5 flex flex-none items-start gap-2.5 rounded-row bg-fill-regular px-3 py-2.5 font-sans text-body text-fg"
    >
      <Smartphone aria-hidden="true" className="mt-px size-4 flex-none text-fg-muted" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{otherInputNoticeLabel(name)}</span>
        <span className="text-body-sm text-fg-muted">
          {undelivered && (
            <>
              Your last keypress{" "}
              <kbd className="rounded-capsule bg-fill-regular px-1.5 font-mono text-fg">
                {undelivered}
              </kbd>{" "}
              was not delivered.{" "}
            </>
          )}
          The view now lays out at the other device&apos;s size; type here to switch back to this
          computer&apos;s size.
        </span>
      </span>
    </div>
  );
}

/** Bottom error/status bar for a pane (exited, unreachable): inset 6px `row`-radius strip on `fill-regular` (decision 0055 revision). */
function PaneStateBar({
  slot,
  role,
  scope,
  target,
  state,
  children,
  actions,
}: {
  slot: string;
  role?: "status";
  scope?: string | undefined;
  target?: string | undefined;
  state?: string | undefined;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <div
      data-slot={slot}
      data-scope={scope}
      data-target={target}
      data-state={state}
      {...(role && { role })}
      className="m-1.5 flex min-h-10 flex-none items-center gap-2 rounded-row bg-fill-regular py-1 pr-1.75 pl-3 font-sans"
    >
      <span className="min-w-0 flex-1 text-body-sm text-fg">{children}</span>
      {actions}
    </div>
  );
}

/** Exit bar (DeskStatePanes "Process exited · code 1 · 2 min ago"): "Rerun" starts a new process, "Close pane" closes the pane. */
export function PaneExitBar({
  code,
  at,
  rerunning,
  rerunError,
  onRerun,
  closeDisabled,
  onClose,
  presented = true,
}: {
  code: number | null;
  at: number | null;
  rerunning: boolean;
  rerunError: boolean;
  onRerun: () => void;
  /** Omit "Close pane" on single-terminal pages where there is no pane to close. */
  closeDisabled?: boolean;
  onClose?: (() => void) | undefined;
  presented?: boolean | undefined;
}) {
  const now = useNow(presented && at !== null);
  return (
    <PaneStateBar
      slot="pane-exit"
      actions={
        <>
          <Button
            type="button"
            variant="float"
            size="small"
            onClick={onRerun}
            disabled={rerunning}
            loading={rerunning}
          >
            Rerun
          </Button>
          {onClose && (
            <Button
              type="button"
              variant="ghost"
              size="small"
              className={PANE_BAR_QUIET_CLASS}
              disabled={closeDisabled}
              onClick={onClose}
            >
              Close pane
            </Button>
          )}
        </>
      }
    >
      {exitLabel(code, at, now)}
      {rerunError && <span className="text-danger"> · Could not rerun; please try again</span>}
    </PaneStateBar>
  );
}

/** Unreachable bar (DeskStatePanes "vps-tokyo unreachable for 3 min · this is the view from before it went offline"): dims the retained view; "Retry" re-reads the target. */
export function PaneLostBar({
  computer,
  since,
  retrying,
  onRetry,
  message,
  allowRetry = true,
  scope,
  target,
  state,
  presented = true,
}: {
  computer: string;
  since: number;
  retrying: boolean;
  onRetry: () => void;
  /** Overrides copy with scoped message for single machine target failures (distinguishing unreachable vs identity mismatch). */
  message?: string | undefined;
  /** Hides Retry button when silent rebinding is rejected (e.g. identity mismatch). */
  allowRetry?: boolean | undefined;
  scope?: string | undefined;
  target?: string | undefined;
  state?: string | undefined;
  presented?: boolean | undefined;
}) {
  const now = useNow(presented && message === undefined);
  return (
    <PaneStateBar
      slot="pane-lost-bar"
      role="status"
      scope={scope}
      target={target}
      state={state}
      actions={
        allowRetry ? (
          <Button
            type="button"
            variant="float"
            size="small"
            onClick={onRetry}
            disabled={retrying}
            loading={retrying}
          >
            Retry
          </Button>
        ) : null
      }
    >
      {message ?? lostLabel(computer, since, now)}
    </PaneStateBar>
  );
}

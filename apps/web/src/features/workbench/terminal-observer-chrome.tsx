// Presentational parts of the terminal observation pane (terminal-observer.tsx): the Pane chrome slots handed to the layout frame,
// the status alerts above the viewport, the search controls, and the Peek loading skeleton. They render from plain values only.
import type { PaneStreamScope } from "@sigo/environment/contract";
import type { TerminalGrid } from "@sigo/terminals/contract";
import { Search } from "lucide-react";

import { Alert, AlertDescription, Button } from "../../ui/index.ts";
import type { ComputerLoss } from "./core-link.ts";
import type { TargetLoss } from "./machine-target-status.ts";
import {
  PaneControl,
  PaneGrid,
  PaneLostBar,
  PaneOtherInput,
  TakeoverBanner,
  paneControlCaption,
} from "./pane-chrome.tsx";
import { holderName, otherInputLabel } from "./pane-status.ts";
import { TerminalSearchBar } from "./terminal-search-bar.tsx";
import type { TakeoverNotice, TerminalChrome, ViewStatus } from "./terminal-session-types.ts";
import type { useTerminalSearch } from "./use-terminal-search.ts";

/** Which lost frame this pane shows: a single Machine target offline, or the remote Computer lost. */
export interface PaneLoss {
  readonly machine: boolean;
  readonly computer: boolean;
  readonly any: boolean;
}

/**
 * Remote Computer lost, single Machine target offline/identity mismatch: keep the last frame and mark scope only on affected Panes.
 * While a remote Computer is offline, the data channel reattaches with backoff and keeps status unchanged (ADR-0028), so check Computer loss
 * rather than stream status.
 */
export function paneLoss(input: {
  readonly targetLoss: TargetLoss | undefined;
  readonly computer: ComputerLoss | undefined;
  readonly exited: boolean;
  readonly status: ViewStatus;
}): PaneLoss {
  const machine = Boolean(input.targetLoss) && !input.exited;
  const computer = Boolean(input.computer) && input.status !== "unavailable";
  return { machine, computer, any: machine || computer };
}

/** Chrome slots for the layout Pane header, banner, and footer. */
export function terminalChrome(input: {
  readonly status: ViewStatus;
  readonly grid: TerminalGrid | undefined;
  readonly notice: TakeoverNotice | undefined;
  readonly exited: boolean;
  readonly loss: PaneLoss;
  readonly targetLoss: TargetLoss | undefined;
  readonly computer: ComputerLoss | undefined;
  readonly barPresented: boolean;
  readonly onThisComputer: boolean;
  readonly retry: () => void;
}): TerminalChrome {
  const { status, grid, notice, exited, loss, targetLoss, computer, barPresented } = input;
  const showOtherInput = !exited && !loss.any && status === "viewing";
  return {
    grid: grid && <PaneGrid grid={grid} />,
    banner: notice?.banner && !exited && !loss.any && <TakeoverBanner holder={notice.holder} />,
    footer:
      loss.machine && targetLoss ? (
        <PaneLostBar
          computer={targetLoss.name}
          since={targetLoss.since ?? 0}
          retrying={false}
          onRetry={targetLoss.retry}
          message={targetLoss.message}
          allowRetry={targetLoss.allowRetry}
          scope={targetLoss.scope}
          target={targetLoss.name}
          state={targetLoss.state}
          presented={barPresented}
        />
      ) : (
        loss.computer &&
        computer && (
          <PaneLostBar
            computer={computer.name}
            since={computer.since}
            retrying={computer.retrying}
            onRetry={computer.retry}
            scope={computer.scope}
            state={computer.state}
            message={computer.message}
            presented={barPresented}
          />
        )
      ),
    control: !exited && !loss.any && <PaneControl connection={status} onRetry={input.retry} />,
    otherInput: showOtherInput && notice ? <PaneOtherInput holder={notice.holder} /> : undefined,
    otherInputText:
      showOtherInput && notice
        ? otherInputLabel(holderName(notice.holder, input.onThisComputer))
        : undefined,
    caption: !exited && !loss.any ? paneControlCaption(status) : undefined,
    gridSize: grid,
  };
}

/** Stream and operation alerts above the terminal viewport. */
export function TerminalStatusAlerts({
  status,
  paneScope,
  quiet,
  exitedBeforeOpen,
  linkInvalid,
  notice,
  onDismissNotice,
}: {
  status: ViewStatus;
  paneScope: PaneStreamScope;
  /** Core or target lost, or the process exited: the stream alerts stay hidden. */
  quiet: boolean;
  exitedBeforeOpen: boolean;
  /** Show the invalid-link alert (hidden while a Peek retains its last frame). */
  linkInvalid: boolean;
  notice: string;
  onDismissNotice: () => void;
}) {
  return (
    <>
      {exitedBeforeOpen && (
        <p role="status" className="text-label text-fg-subtle">
          Process exited before opening; no saved view is available.
        </p>
      )}
      {linkInvalid && (
        <Alert variant="destructive">
          <AlertDescription>Terminal link is no longer valid.</AlertDescription>
        </Alert>
      )}
      {status === "closed" && !quiet && (
        <Alert
          variant="destructive"
          data-slot="pane-stream-lost"
          data-scope="pane_stream"
          data-state={paneScope}
        >
          <AlertDescription>Terminal connection closed.</AlertDescription>
        </Alert>
      )}
      {status === "error" && !quiet && (
        <Alert
          variant="destructive"
          data-slot="pane-stream-lost"
          data-scope="pane_stream"
          data-state={paneScope}
        >
          <AlertDescription>
            Could not open this terminal. Make sure the computer is online and try again.
          </AlertDescription>
        </Alert>
      )}
      {notice && (
        <Alert dismissLabel="Dismiss notice" onDismiss={onDismissNotice}>
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}
    </>
  );
}

/** Floating search button (layout Panes only) and the search bar once opened. */
export function TerminalSearchControls({
  search,
  showToggle,
  hint,
}: {
  search: ReturnType<typeof useTerminalSearch>;
  showToggle: boolean;
  hint: string;
}) {
  return (
    <>
      {showToggle && !search.opened && (
        <Button
          type="button"
          variant="float"
          size="small"
          iconOnly
          className="absolute top-2 right-2 z-10"
          aria-label="Search current terminal"
          title={hint ? `Search current terminal (${hint})` : "Search current terminal"}
          onClick={search.open}
        >
          <Search aria-hidden="true" />
        </Button>
      )}
      {search.opened && (
        <TerminalSearchBar
          available={search.available}
          query={search.query}
          caseSensitive={search.caseSensitive}
          canStep={search.canStep}
          result={search.result}
          close={search.close}
          changeCase={search.changeCase}
          search={search.search}
          setQuery={search.setQuery}
          step={search.step}
          retryPage={search.retryPage}
        />
      )}
    </>
  );
}

/** Terminal Peek skeleton while the first frame is not ready. */
export function PeekLoading() {
  return (
    <div className="terminal-peek-loading" role="status" aria-label="Connecting to the terminal">
      {["42%", "60%", "35%", "54%", "30%", "48%"].map((width) => (
        <span key={width} aria-hidden="true" style={{ width }} />
      ))}
    </div>
  );
}

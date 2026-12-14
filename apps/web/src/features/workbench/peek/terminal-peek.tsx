import type { TerminalDirectory, TerminalGrid, TerminalReference } from "@sigo/terminals/contract";
import { Link } from "@tanstack/react-router";
import { Copy, Ellipsis, X } from "lucide-react";
import { use, useEffect, useEffectEvent, useId, useState } from "react";
import { toast } from "sonner";

import {
  AgentMark,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  StatusDot,
  statusLabel,
  waitedLabel,
} from "../../../ui/index.ts";
import { useDesktopBridge } from "../../desktop/use-desktop-bridge.ts";
import {
  resolveProjectedTerminal,
  useEnvironmentTerminal,
} from "../../environment/environment-terminal-store.ts";
import { useComputerInbox } from "../../inbox/inbox-api.ts";
import { openAdjacentInboxTerminal } from "../../inbox/inbox-visible-order.ts";
import { useInboxNavigation, useOpenWorkbenchTerminal } from "../../inbox/use-inbox-navigation.ts";
import { terminalLink } from "../../terminals/terminal-links.ts";
import { useCoreLink } from "../core-link.ts";
import {
  isMachineTargetOffline,
  machineTargetLoss,
  useMachineTargetRecovery,
} from "../machine-target-status.ts";
import { useSplitBeside } from "../pane-requests.ts";
import { agentLabel, paneEntry } from "../pane-status.ts";
import { isApple } from "../shortcuts.ts";
import { SingleTerminalStage } from "../single-terminal-stage.tsx";
import { TerminalObserver } from "../terminal-observer.tsx";
import { useNow } from "../use-now.ts";
import { userTerminalClipboard } from "../user-terminal-clipboard.ts";
import { WindowSceneRole } from "../window-scene.ts";
import { useComputerClient } from "../workbench-context.ts";
import { animateTerminalPin } from "./animate-terminal-pin.ts";
import { FinishedPeekScreen } from "./finished-peek-screen.tsx";
import { PeekPaneDropPreview } from "./peek-pane-drop-preview.tsx";
import { usePeekShell } from "./use-peek-shell.ts";

import "./terminal-peek.css";

export function TerminalPeek({
  reference,
  directory,
  pinned,
  sidebarCollapsed,
  railOpen,
  onClose,
  onConnectionEnd,
}: {
  reference: TerminalReference;
  directory: TerminalDirectory | undefined;
  pinned: boolean;
  sidebarCollapsed: boolean;
  railOpen: boolean;
  onClose: (restoreFocus: boolean) => void;
  onConnectionEnd: () => void;
}) {
  const titleId = useId();
  const [ownsInput, setOwnsInput] = useState(false);
  const [pinning, setPinning] = useState(false);
  const [readyGeneration, setReadyGeneration] = useState<number>();
  const [grid, setGrid] = useState<TerminalGrid>();
  const desktop = useDesktopBridge();
  const coreLink = useCoreLink();
  const active = use(WindowSceneRole) === "active";
  const client = useComputerClient(reference.environmentId);
  const core = directory?.cores.find(({ coreId }) => coreId === reference.coreId);
  const liveTerminal = useEnvironmentTerminal(client, reference.coreId, reference.address);
  const terminal = resolveProjectedTerminal(
    client,
    liveTerminal,
    core?.terminals,
    reference.address,
  );
  const recoveries =
    useMachineTargetRecovery(reference.coreId, core?.machine) + coreLink.recoveries;
  const ready = readyGeneration === recoveries;
  const { inbox } = useComputerInbox(reference.environmentId);
  const liveEntry = paneEntry(inbox?.entries ?? [], reference);
  const [lastEntry, setLastEntry] = useState(liveEntry);
  if (liveEntry && lastEntry !== liveEntry) setLastEntry(liveEntry);
  const entry = liveEntry ?? lastEntry;
  const finished = terminal?.state === "finished";
  const [retained, setRetained] = useState<true | false | undefined>(finished ? false : undefined);
  const machineOffline = isMachineTargetOffline(core?.machine);
  const now = useNow(active && (machineOffline || (finished && terminal?.finishedAt != null)));
  const targetLoss = machineTargetLoss(core?.machine, now, onConnectionEnd);
  const elapsed = waitedLabel(terminal?.finishedAt ?? null, now);
  const group = finished ? (terminal.exitCode ? "attention" : "done") : entry?.group;
  const status =
    (finished && terminal.exitCode) || entry?.state === "error"
      ? "Error"
      : group && statusLabel(group);
  const parent = entry?.parent;
  const parentTitle = parent && paneEntry(inbox?.entries ?? [], parent)?.title;
  const openTerminal = useInboxNavigation();
  const openWorkbenchTerminal = useOpenWorkbenchTerminal();
  const splitBeside = useSplitBeside();
  const pinTarget =
    splitBeside?.environmentId === reference.environmentId &&
    splitBeside.coreId === reference.coreId
      ? splitBeside
      : undefined;
  const pinKey = isApple ? "⌘↵" : "Ctrl+Enter";
  const title =
    [entry?.title, terminal?.title, terminal?.name].find(
      (title) => title && title !== reference.address,
    ) ?? "Terminal";
  const observing =
    !ownsInput && !finished && retained === undefined && !coreLink.lost && !targetLoss;
  const gridLabel = grid && `${grid.cols}×${grid.rows}`;
  const { sheetRef, geometry, onHeaderDragStart, paneDropTarget } = usePeekShell({
    sidebarCollapsed,
    railOpen,
    placement: { kind: "fill" },
    keepOpenSelectors: ["[data-inbox-entry]", "[data-terminal-peek-actions]"],
    dismissEnabled: active,
    pinAnchor: pinTarget?.paneId,
    onDropAsPane: pinTarget && !pinning ? (drop) => pin(drop.direction) : undefined,
    onDismiss(restoreFocus, event) {
      // A click on blank chrome would otherwise move focus back to the document after restoration.
      if (restoreFocus) event.preventDefault();
      onClose(restoreFocus);
    },
  });

  const focusPinned = useEffectEvent(() => void openWorkbenchTerminal(reference));
  useEffect(() => {
    // During our own write, its receipt controls focus. A rejected write yields to the shared layout.
    if (pinned && active && !pinning) focusPinned();
  }, [pinned, active, pinning]);

  function pin(direction: "right" | "down" = "right") {
    if (!pinTarget || pinning || !active || sheetRef.current?.closest("[inert]")) return;
    const bounds = sheetRef.current?.getBoundingClientRect();
    setPinning(true);
    const started = pinTarget.split(reference.address, {
      direction,
      onExisting: () => setPinning(false),
      onPinned(paneId) {
        setPinning(false);
        onClose(false);
        if (bounds) animateTerminalPin(bounds, paneId);
      },
      onRejected: () => setPinning(false),
    });
    if (!started) setPinning(false);
  }

  async function copyAddress() {
    const clipboard = userTerminalClipboard(desktop);
    try {
      if (!clipboard) throw new Error("Clipboard unavailable");
      await clipboard.writeText(reference.address);
      toast.success("Address copied");
    } catch {
      toast.error("Could not copy address.");
    }
  }

  return (
    <section
      ref={sheetRef}
      className="terminal-peek"
      role="dialog"
      aria-labelledby={titleId}
      aria-modal={false}
      inert={!active}
      tabIndex={-1}
      style={geometry}
      onKeyDownCapture={(event) => {
        if (
          event.nativeEvent.isComposing ||
          event.defaultPrevented ||
          (event.target instanceof Element && event.target.closest("[data-terminal-search]"))
        )
          return;
        if (
          event.key === "Enter" &&
          (event.metaKey || (!isApple && event.ctrlKey)) &&
          !event.altKey &&
          !event.shiftKey
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) pin();
          return;
        }
        if (ownsInput || (event.target instanceof Element && event.target.closest('[role="menu"]')))
          return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose(true);
        } else if (
          observing &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          (event.key === "ArrowUp" || event.key === "ArrowDown")
        ) {
          event.preventDefault();
          event.stopPropagation();
          openAdjacentInboxTerminal(reference, event.key === "ArrowUp" ? -1 : 1);
        }
      }}
    >
      <header
        data-slot="terminal-peek-header"
        className="flex h-10 flex-none items-center gap-2 border-b border-line-hair px-3 data-draggable-pin:cursor-grab"
        data-draggable-pin={onHeaderDragStart !== undefined || undefined}
        onPointerDown={onHeaderDragStart}
      >
        <AgentMark
          agent={agentLabel(
            entry?.agent ?? (terminal?.program?.agent ? terminal.program.key : null),
          )}
          fallback={entry ? "agent" : "shell"}
          aria-hidden="true"
        />
        <h2 id={titleId} className="min-w-0 truncate text-label font-semibold">
          {title}
          <span className="sr-only"> peek</span>
        </h2>
        {group && status && (
          <span className="flex flex-none items-center text-caption text-fg-muted">
            <StatusDot status={group} variant="dot" className="mr-1.5" />
            {status}
          </span>
        )}
        {parent && (
          <Link
            {...terminalLink(parent)}
            onClick={(event) => void openTerminal(event, parent)}
            title="Open the parent agent"
            className="min-w-0 truncate text-caption text-fg-muted no-underline hover:underline"
          >
            from{" "}
            {parentTitle && parentTitle !== parent.address
              ? parentTitle
              : compactParentAddress(parent.address)}
          </Link>
        )}
        <span className="flex-1" />
        {ownsInput && !finished && (
          <span role="status" className="text-caption text-fg-subtle">
            You took control
          </span>
        )}
        <Button
          type="button"
          variant="secondary"
          size="small"
          disabled={!pinTarget || pinning}
          onClick={() => pin()}
        >
          Open as pane <kbd aria-hidden="true">{pinKey}</kbd>
        </Button>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="small" iconOnly aria-label="More actions">
              <Ellipsis aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" data-terminal-peek-actions>
            <DropdownMenuItem onSelect={() => void copyAddress()}>
              <Copy aria-hidden="true" />
              Copy address
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          type="button"
          variant="ghost"
          size="small"
          iconOnly
          aria-label="Close peek"
          onClick={() => onClose(true)}
        >
          <X aria-hidden="true" />
        </Button>
      </header>
      <div
        className="terminal-peek-observing"
        data-observing={(observing && ready) || finished || undefined}
      >
        {observing && ready && (
          <>
            <span role="status">Observing · type to take control</span>
            {gridLabel && <span className="ml-auto">Size kept at {gridLabel}</span>}
          </>
        )}
        {finished && (
          <>
            <span role="status">
              Finished
              {elapsed && terminal.finishedAt != null && (
                <>
                  {" "}
                  <time dateTime={new Date(terminal.finishedAt).toISOString()}>
                    {elapsed}
                    {elapsed !== "just now" && " ago"}
                  </time>
                </>
              )}
              {terminal.exitCode != null && ` · exit code ${terminal.exitCode}`}
            </span>
            <span className="ml-auto">Last screen</span>
          </>
        )}
      </div>
      <div className="terminal-peek-body">
        {finished && (retained === false || (!ready && retained !== true)) ? (
          <FinishedPeekScreen reference={reference} />
        ) : (
          <SingleTerminalStage terminal={reference.address}>
            <TerminalObserver
              key={recoveries}
              inboxEntry={liveEntry}
              targetLoss={targetLoss}
              recovered={recoveries > 0}
              reference={reference}
              localFilePaths={
                client.target.via === "local" &&
                !!core &&
                !core.machine &&
                !reference.address.includes("/")
              }
              title={title}
              onConnectionEnd={onConnectionEnd}
              presented={active}
              peek={{
                focusRoot: sheetRef,
                onOwnership: setOwnsInput,
                onEnd: setRetained,
                retained,
                ready,
                onReady: () => setReadyGeneration(recoveries),
                onGrid: setGrid,
              }}
              exited={finished}
            />
          </SingleTerminalStage>
        )}
      </div>
      <footer className="flex h-8 flex-none items-center gap-3 border-t border-line-hair px-3 text-caption text-fg-subtle">
        {!ownsInput && (
          <span>
            <kbd>Esc</kbd> Close
          </span>
        )}
        <span>
          <kbd>{pinKey}</kbd> Open as pane
        </span>
        {observing && (
          <span>
            <kbd>↑ ↓</kbd> Browse Inbox
          </span>
        )}
        {ownsInput && <span>Click outside to close</span>}
        {ready && gridLabel && <span className="ml-auto font-mono">{gridLabel}</span>}
      </footer>
      <PeekPaneDropPreview target={paneDropTarget} slot="terminal-peek-pin-drop" />
    </section>
  );
}

function compactParentAddress(address: string) {
  const short = address.split("/").at(-1)?.slice(-6) ?? "";
  if (short.length < 2) return "parent";
  return `…${short === address ? short.slice(1) : short}`;
}

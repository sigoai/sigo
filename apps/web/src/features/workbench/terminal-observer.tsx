import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import type {
  ControlHolder,
  InboxEntry,
  TerminalGrid,
  TerminalReference,
} from "@sigo/terminals/contract";
import { Search } from "lucide-react";
import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";

import { Alert, AlertDescription, Button } from "../../ui/index.ts";
import { useEnvironmentRenewing } from "../environment/use-environment.ts";
import { useSeenAgent } from "../inbox/use-seen-agent.ts";
import { useAppearance, useResolvedTheme } from "../settings/appearance.ts";
import { terminalFontFamily, terminalLook } from "../settings/terminal-appearance.ts";
import { resolvePaneStreamScope } from "./connection-scopes.ts";
import { useCoreLink } from "./core-link.ts";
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
import { useLoadingPeekInput } from "./peek/use-loading-peek-input.ts";
import { useShortcut, useShortcutHint } from "./shortcuts.ts";
import { TerminalHistoryBoundary } from "./terminal-history-boundary.tsx";
import { registerTerminalPaneTarget } from "./terminal-pane-targets.ts";
import type {
  ShellAdoption,
  TerminalSessionView,
  TerminalShell,
  WorkbenchTerminalSession,
} from "./terminal-runtime/workbench-terminal-session.ts";
import { TerminalSearchBar } from "./terminal-search-bar.tsx";
import type {
  TakeoverNotice,
  TerminalChrome,
  ViewerConnection,
  ViewStatus,
} from "./terminal-session-types.ts";
import { useTerminalAppearance } from "./use-terminal-appearance.ts";
import { useTerminalClipboard } from "./use-terminal-clipboard.ts";
import { useTerminalConnection } from "./use-terminal-connection.ts";
import { useTerminalFocus } from "./use-terminal-focus.ts";
import { useTerminalKeyboardAccess } from "./use-terminal-keyboard-access.ts";
import { useTerminalSearch } from "./use-terminal-search.ts";
import { useTerminalViewport } from "./use-terminal-viewport.tsx";
import { WindowSceneRole } from "./window-scene.ts";
import { useComputerClient, useWorkbench } from "./workbench-context.ts";
import { useOptionalWorkbenchStores } from "./workbench-stores.tsx";
import type { PanePosition } from "./workspace-position.ts";

export type { TerminalChrome } from "./terminal-session-types.ts";

/** Stand-in state while a runtime-owned pane waits for its session (stage or terminal state not ready yet). */
const PENDING_SESSION = createStore<TerminalSessionView>(() => ({
  status: "connecting",
  grid: undefined,
  error: "",
  notice: undefined,
  recoveryGated: false,
}));

function nextValue<T>(update: SetStateAction<T>, current: T): T {
  return typeof update === "function" ? (update as (previous: T) => T)(current) : update;
}

/**
 * Terminal observation Pane: connection and input flow through use-terminal-connection -> terminal-session.ts; this handles only React state, focus, and Pane chrome.
 * Layout Panes provide their own frame. Terminal Peek provides its header and displays terminal loss within the sheet.
 */
export function TerminalObserver({
  reference,
  title,
  inboxEntry,
  peek,
  onConnectionEnd,
  viewportKey,
  paneFontSize,
  frame,
  cardFocused,
  exited = false,
  pane,
  onViewers,
  visible: paneVisible = true,
  presented: panePresented = true,
  targetLoss,
  recovered = false,
  runtime,
}: {
  reference: TerminalReference;
  title: string;
  inboxEntry?: InboxEntry | undefined;
  peek?: {
    readonly focusRoot: RefObject<HTMLElement | null>;
    readonly onOwnership: (owned: boolean) => void;
    readonly onEnd: (retained: boolean) => void;
    readonly retained?: boolean | undefined;
    readonly ready: boolean;
    readonly onReady: () => void;
    readonly onGrid: (grid: TerminalGrid | undefined) => void;
  };
  onConnectionEnd: () => void;
  /** Layout Pane: scroll position is persisted locally under this key; omitted in Terminal Peek. */
  viewportKey?: string;
  /** Per-Pane font size (from the Pane menu); falls back to appearance preferences when unset. */
  paneFontSize?: number | undefined;
  /** Layout Panes place size and control hints in their own header bar; Terminal Peek owns its own header. */
  frame?: (chrome: TerminalChrome, view: ReactNode) => ReactNode;
  /**
   * Whether the outer Pane card is focused (decision 0023): terminal background follows card surface so the whole card brightens on focus change.
   * Terminal Peek has no Pane card.
   */
  cardFocused?: boolean;
  /**
   * Process exited (terminal ended in directory): stop connecting, keep the last frame visible when it exited, and omit control/disconnect notices;
   * the Pane provides the exit bar.
   */
  exited?: boolean;
  /** Focus requests route to the terminal by its Pane position in the shared layout. */
  pane?: PanePosition;
  /** Presence projection (SIGO-115): who else besides this client currently has this terminal open; reports empty on disconnect or unmount. */
  onViewers?: (viewers: readonly ControlHolder[]) => void;
  visible?: boolean;
  /** Whether this Pane's Tab/page is currently presented (false for hidden Tabs or hidden layers so relative-time timers stay disarmed). */
  presented?: boolean | undefined;
  /** Single Machine target failure: suspend only this Pane and preserve its last frame without affecting local or other targets. */
  targetLoss?: TargetLoss | undefined;
  /** Reconnect attach triggered by single Machine target recovery: follows first-frame/control gating and takeover arbitration. */
  recovered?: boolean | undefined;
  /**
   * Layout panes of the workbench (ADR-0047): the terminal session is owned by the WorkbenchTerminalRuntime and this card only adopts it
   * while shown (`session` is undefined until the runtime opens it). Omitted for Peek and standalone terminals, which own their session.
   */
  runtime?: { readonly session: WorkbenchTerminalSession | undefined } | undefined;
}) {
  const { environmentId, address } = reference;
  const client = useComputerClient(environmentId);
  const appearance = useAppearance();
  const fontSize = paneFontSize ?? appearance.terminalFontSize;
  const fontFamily = terminalFontFamily(appearance.terminalFont);
  const ownConnection = useRef<ViewerConnection | null>(null);
  const [ownStatus, setOwnStatus] = useState<ViewStatus>("connecting");
  const [attempt, setAttempt] = useState(0);
  const [ownRecoveryGated, setOwnRecoveryGated] = useState(false);
  // Actual core cols/rows: from terminal stream resize events, never estimated from local canvas.
  const [ownGrid, setOwnGrid] = useState<TerminalGrid>();
  const [ownError, setOwnError] = useState("");
  const [imageError, setImageError] = useState("");
  // Another device just typed: header shows "<device> just typed", and a takeover banner appears if this device previously held control. Dismissed after 10s or on local input.
  const [ownNotice, setOwnNotice] = useState<TakeoverNotice>();
  // Runtime-owned layout panes read connection state from their session instead (it outlives this card while the Tab is hidden).
  const owned = runtime?.session;
  const shared = useStore(owned?.state ?? PENDING_SESSION, (view) => view);
  const status = runtime ? shared.status : ownStatus;
  const grid = runtime ? shared.grid : ownGrid;
  const operationError = runtime ? shared.error : ownError;
  const notice = runtime ? shared.notice : ownNotice;
  const recoveryGated = runtime ? shared.recoveryGated : ownRecoveryGated;
  const connection = owned?.connection ?? ownConnection;
  function setStatus(next: ViewStatus) {
    if (owned) owned.state.setState({ status: next });
    else setOwnStatus(next);
  }
  function setOperationError(update: SetStateAction<string>) {
    if (owned) owned.state.setState({ error: nextValue(update, owned.state.getState().error) });
    else setOwnError(update);
  }
  function setNotice(update: SetStateAction<TakeoverNotice | undefined>) {
    if (owned) owned.state.setState({ notice: nextValue(update, owned.state.getState().notice) });
    else setOwnNotice(update);
  }
  // Local core disconnected: keep last frame visible (dimmed by the workbench) and suppress this Pane's disconnect notice. Parent swaps key on recovery to remount and reconnect.
  const coreLink = useCoreLink();
  const onThisComputer = useWorkbench().localEnvironmentId !== undefined;

  const reportViewers = useEffectEvent((viewers: readonly ControlHolder[]) => onViewers?.(viewers));

  // Viewport is hidden before the screen appears (cannot receive focus), so defer focus fulfillment until viewing starts.
  const windowRole = use(WindowSceneRole);
  const visible = paneVisible && windowRole === "active";
  const barPresented = panePresented && windowRole !== "hidden";
  // Keep drawing the source scene while opening a remote target, without foreground attention.
  const preparing = paneVisible && windowRole === "source";
  // Backing core or Machine target lost (SIGO-257/259): pause input and keep the last frame visible.
  const pausedByLoss = coreLink.lost || Boolean(targetLoss);
  const viewing = status === "viewing";
  useSeenAgent(
    inboxEntry,
    viewing && visible && !pausedByLoss && !coreLink.computer && (!peek || peek.ready),
  );
  const actionTarget = JSON.stringify([environmentId, reference.coreId, address, viewportKey]);
  const activeTerminal = viewing && visible && !exited && !targetLoss && (cardFocused ?? true);
  const {
    host,
    viewport,
    attach,
    controls: viewportControls,
    atHistoryTop,
    historyTrimmed,
  } = useTerminalViewport(activeTerminal, actionTarget, Boolean(peek));
  const keyboard = useTerminalKeyboardAccess(
    connection,
    viewport,
    visible && !exited && !targetLoss && (!peek || (!pausedByLoss && status !== "unavailable")),
    viewing,
    Boolean(peek),
  );
  const search = useTerminalSearch({
    target: actionTarget,
    active: activeTerminal,
    focusOutput: keyboard.focusOutput,
  });
  const searchHint = useShortcutHint("terminal-search", keyboard.desktop);
  const attachClipboard = useTerminalClipboard(connection, viewport, {
    target: actionTarget,
    active: activeTerminal,
    inputEnabled: keyboard.enabled,
    report: setOperationError,
    reportImage: setImageError,
  });
  const attachViewport = useEffectEvent<typeof attach>((view, historyRows, ownsGrid) => {
    view.setInputEnabled(keyboard.enabled);
    const detachViewport = attach(view, historyRows, ownsGrid);
    const detachClipboard = attachClipboard(view);
    const detachSearch = search.attach(view);
    return {
      rememberReflow: (cols) => detachViewport?.rememberReflow(cols),
      historySynced: () => detachViewport?.historySynced(),
      commitGrid(original) {
        detachViewport?.commitGrid(original);
      },
      reveal: () => detachViewport?.reveal(),
      screenScale: () => detachViewport?.screenScale() ?? 1,
      dispose() {
        detachSearch();
        detachClipboard();
        detachViewport?.dispose();
      },
    };
  });
  const { focusHandlers, focusRequested } = useTerminalFocus({
    enterInput: keyboard.enter,
    reference,
    peek: Boolean(peek),
    viewport,
    pane,
    viewing,
    visible: visible && !preparing,
  });

  const peekCanInput = Boolean(peek && visible && !exited && !pausedByLoss);
  useLoadingPeekInput(
    peek?.focusRoot,
    viewport,
    connection,
    peekCanInput && !peek?.ready && (status === "connecting" || viewing),
    peekCanInput && Boolean(peek?.ready) && viewing,
  );

  const focusPeekInput = useEffectEvent(() => {
    if (peek?.focusRoot.current === document.activeElement) keyboard.enter();
  });
  useEffect(() => {
    if (peek?.ready && viewing && visible) focusPeekInput();
  }, [peek, viewing, visible]);

  const ownSession = useTerminalConnection({
    peek,
    preparing,
    client,
    reference,
    title,
    computerName: coreLink.computerName,
    host,
    viewport,
    connection: ownConnection,
    visible,
    coreLost: pausedByLoss || Boolean(peek && exited),
    recovery: coreLink.recoveries > 0 || recovered || attempt > 0,
    fontSize,
    fontFamily,
    // Runtime-owned panes never open their own connection.
    exited: exited || Boolean(runtime),
    attempt,
    setAttempt,
    setStatus: setOwnStatus,
    setGrid: setOwnGrid,
    setError: setOwnError,
    setNotice: setOwnNotice,
    setRecoveryGated: setOwnRecoveryGated,
    reportViewers,
    onFrame: coreLink.reportFrame,
    attachViewport,
    onConnectionEnd,
  });
  const session = owned?.session ?? ownSession;
  const enterInput = useEffectEvent(() => {
    if (keyboard.enabled) keyboard.enter();
    else viewport.current?.focus({ preventScroll: true });
  });

  // Adopt the runtime session while this card is mounted (ADR-0047): its view moves under this card and binds this viewport in the
  // same commit, so a Tab switch draws the new scene without waiting for a connection.
  const anchor = useRef<HTMLDivElement>(null);
  const adoption = useRef<ShellAdoption | undefined>(undefined);
  const shell = (): TerminalShell | undefined => {
    if (!viewport.current || !anchor.current) return undefined;
    return {
      viewport: viewport.current,
      anchor: anchor.current,
      attachViewport,
      visible,
      preparing,
      coreLost: pausedByLoss,
      fontSize,
      fontFamily,
      title,
      reportViewers,
      onFrame: (at) => coreLink.reportFrame?.(at),
      onConnectionEnd,
      focus: () => enterInput(),
    };
  };
  const shellNow = useEffectEvent(shell);
  useLayoutEffect(() => {
    const current = shellNow();
    if (!owned || !current) return;
    host.current = owned.host;
    const adopted = owned.adopt(current);
    adoption.current = adopted;
    return () => {
      if (adoption.current === adopted) adoption.current = undefined;
      adopted.release();
      if (host.current === owned.host) host.current = null;
    };
  }, [owned, host]);
  useLayoutEffect(() => {
    const current = shell();
    if (current) adoption.current?.update(current);
  });

  // Register this live terminal pane so Peek selection & Files rail actions can target it with guarded paste (SIGO-431).
  const stores = useOptionalWorkbenchStores();
  const paneId = pane?.paneId;
  const accessSignal = client.access?.signal;
  useEffect(() => {
    // Runtime-owned terminals register with the runtime, shown or not.
    if (!stores || peek || runtime || exited || !address || accessSignal?.aborted) return;
    const unregister = registerTerminalPaneTarget(stores, {
      reference: { environmentId, coreId: reference.coreId, address },
      paneId,
      title,
      getControlSnapshot: () =>
        ownConnection.current?.localVt?.controlSnapshot() ?? { owner: "none", epoch: 0 },
      guardedPaste: (text, options) => {
        const localVt = ownConnection.current?.localVt;
        if (!localVt) return Promise.resolve({ status: "aborted", reason: "unavailable" });
        return localVt.guardedPaste(text, options);
      },
      focus: () => enterInput(),
    });
    accessSignal?.addEventListener("abort", unregister, { once: true });
    return () => {
      accessSignal?.removeEventListener("abort", unregister);
      unregister();
    };
  }, [
    environmentId,
    reference.coreId,
    address,
    paneId,
    title,
    exited,
    peek,
    runtime,
    stores,
    accessSignal,
  ]);

  useShortcut("redraw-terminal", () => (session.current?.redraw() ? undefined : false), {
    registered: activeTerminal,
    availableNow: () => session.current?.canRedraw() ?? false,
    target: actionTarget,
    unavailableReason: "Type in this terminal first to take control before redrawing.",
  });

  // When the Environment is renewing (reconnecting via Relay after stream drop), queue "reconnect terminal" until renewal finishes:
  // otherwise the attempt still carries the expired session and is guaranteed to fail on the first try (SIGO-97 B12).
  const renewing = useEnvironmentRenewing();
  const [retryQueued, setRetryQueued] = useState(false);
  if (retryQueued && !renewing) {
    setRetryQueued(false);
    if (owned) queueMicrotask(() => owned.restart());
    else setAttempt(attempt + 1);
  }

  function retry() {
    setStatus("connecting");
    if (renewing) setRetryQueued(true);
    else if (owned) owned.restart();
    else setAttempt((value) => value + 1);
  }

  const look = terminalLook(appearance, useResolvedTheme());
  useTerminalAppearance({
    session,
    connection,
    viewport,
    visible: visible || preparing,
    fontSize,
    fontFamily,
    cardFocused,
    look,
    retry,
  });

  // Remote Computer lost, single Machine target offline/identity mismatch, or single Pane stream drop: keep the last frame and mark scope only on affected Panes without involving others.
  // While a remote Computer is offline, the data channel reattaches with backoff and keeps status unchanged (ADR-0028), so check Computer loss rather than stream status.
  const computer = coreLink.computer;
  const machineLostFrame = Boolean(targetLoss) && !exited;
  const computerLostFrame = Boolean(computer) && status !== "unavailable";
  const lostFrame = machineLostFrame || computerLostFrame;
  const paneScope = resolvePaneStreamScope({ status, pausedByLoss, exited });
  // Another device just typed: dismiss banner after 10s; typing locally also clears it immediately.
  const clearNotice = useEffectEvent(() => setNotice(undefined));
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => clearNotice(), 10_000);
    return () => clearTimeout(timer);
  }, [notice]);
  const banner = notice?.banner && !exited && !lostFrame && (
    <TakeoverBanner holder={notice.holder} />
  );
  const showOtherInput = !exited && !lostFrame && status === "viewing";
  const chrome: TerminalChrome = {
    grid: grid && <PaneGrid grid={grid} />,
    banner,
    footer:
      machineLostFrame && targetLoss ? (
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
        computerLostFrame &&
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
    control: !exited && !lostFrame && <PaneControl connection={status} onRetry={retry} />,
    otherInput: showOtherInput && notice ? <PaneOtherInput holder={notice.holder} /> : undefined,
    otherInputText:
      showOtherInput && notice
        ? otherInputLabel(holderName(notice.holder, onThisComputer))
        : undefined,
    caption: !exited && !lostFrame ? paneControlCaption(status) : undefined,
    gridSize: grid,
  };

  const view = (
    <section
      className="terminal-view"
      data-focus-requested={focusRequested ? "true" : undefined}
      aria-label={title}
      {...focusHandlers}
    >
      {!peek && exited && status === "connecting" && (
        <p role="status" className="text-label text-fg-subtle">
          Process exited before opening; no saved view is available.
        </p>
      )}
      {status === "unavailable" && !pausedByLoss && !exited && !peek?.retained && (
        <Alert variant="destructive">
          <AlertDescription>Terminal link is no longer valid.</AlertDescription>
        </Alert>
      )}
      {status === "closed" && !pausedByLoss && !exited && (
        <Alert
          variant="destructive"
          data-slot="pane-stream-lost"
          data-scope="pane_stream"
          data-state={paneScope}
        >
          <AlertDescription>Terminal connection closed.</AlertDescription>
        </Alert>
      )}
      {status === "error" && !pausedByLoss && !exited && (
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
      {(imageError || operationError) && (
        <Alert
          dismissLabel="Dismiss notice"
          onDismiss={() => (imageError ? setImageError("") : setOperationError(""))}
        >
          <AlertDescription>{imageError || operationError}</AlertDescription>
        </Alert>
      )}
      <div className="terminal-presentation">
        <div
          ref={viewport}
          inert={windowRole === "source"}
          className="terminal-viewport focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset"
          data-scene-address={address}
          data-scene-look={look}
          data-scene-font-size={fontSize}
          data-scene-font-family={fontFamily}
          data-lost={lostFrame || paneScope === "disconnected" || undefined}
          data-pane-scope={paneScope}
          data-recovery-gated={recoveryGated || undefined}
          data-terminal-input-active={keyboard.inputActive || undefined}
          role="region"
          aria-label="Terminal screen"
          tabIndex={0}
          {...keyboard.viewportHandlers}
          onClick={(event) => {
            // Fitted canvas may be smaller than the viewport. Clicking blank space also enters terminal input while keyboard focus on the viewport still allows scrolling back.
            const target = event.target;
            if (
              event.detail > 0 &&
              document.activeElement === event.currentTarget &&
              target instanceof Element &&
              !target.closest("[data-terminal-view]")
            )
              keyboard.enter();
          }}
        >
          {/* Cmd/Ctrl+click on links is handled by the view: it only opens allowlisted protocols without opener (story 25). */}
          <div className="terminal-scroll-content">
            {runtime ? (
              // The runtime session's own host (and terminal view) is moved in here while adopted.
              <div ref={anchor} className="terminal-scroll-anchor" />
            ) : (
              <div className="terminal-scroll-anchor">
                <div ref={host} className="terminal-canvas-host" />
              </div>
            )}
          </div>
        </div>
        {viewing && visible && !exited && (
          <TerminalHistoryBoundary atTop={atHistoryTop} trimmed={historyTrimmed} />
        )}
        {!peek && activeTerminal && !search.opened && (
          <Button
            type="button"
            variant="float"
            size="small"
            iconOnly
            className="absolute top-2 right-2 z-10"
            aria-label="Search current terminal"
            title={
              searchHint ? `Search current terminal (${searchHint})` : "Search current terminal"
            }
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
        {viewportControls}
        {peek && !peek.ready && !exited && (viewing || status === "connecting") && (
          <div
            className="terminal-peek-loading"
            role="status"
            aria-label="Connecting to the terminal"
          >
            {["42%", "60%", "35%", "54%", "30%", "48%"].map((width) => (
              <span key={width} aria-hidden="true" style={{ width }} />
            ))}
          </div>
        )}
      </div>
      {peek && chrome.footer}
    </section>
  );
  return frame ? frame(chrome, view) : view;
}

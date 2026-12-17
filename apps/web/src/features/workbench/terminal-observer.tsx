import type { ControlHolder } from "@sigo/terminals/contract";
import { use, useEffect, useEffectEvent, useState } from "react";

import { ExplainerPublicationConsentCorner } from "../explainers/explainer-publication-consent.tsx";
import { TerminalExplainerRequests } from "../explainers/explainer-request-card.tsx";
import { useSeenAgent } from "../inbox/use-seen-agent.ts";
import { useAppearance, useResolvedTheme } from "../settings/appearance.ts";
import { terminalFontFamily, terminalLook } from "../settings/terminal-appearance.ts";
import { resolvePaneStreamScope } from "./connection-scopes.ts";
import { useCoreLink } from "./core-link.ts";
import { useShortcut, useShortcutHint } from "./shortcuts.ts";
import { TerminalHistoryBoundary } from "./terminal-history-boundary.tsx";
import {
  PeekLoading,
  TerminalSearchControls,
  TerminalStatusAlerts,
  terminalChrome,
} from "./terminal-observer-chrome.tsx";
import {
  usePeekInput,
  useShellAdoption,
  useStandaloneTerminalTarget,
  useViewportAttachment,
} from "./terminal-observer-hooks.ts";
import { useNoticeExpiry, useObserverState, useTerminalRetry } from "./terminal-observer-state.ts";
import type { TerminalObserverProps } from "./terminal-session-types.ts";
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

export type { TerminalChrome, TerminalObserverProps } from "./terminal-session-types.ts";

/**
 * Terminal observation Pane: connection and input flow through use-terminal-connection -> terminal-session.ts; this handles only React state, focus, and Pane chrome.
 * Layout Panes provide their own frame. Terminal Peek provides its header and displays terminal loss within the sheet.
 * Connection state comes from terminal-observer-state.ts for either ownership mode (self-owned or runtime-owned, ADR-0049).
 */
export function TerminalObserver({
  reference,
  title,
  inboxEntry,
  peek,
  onConnectionEnd,
  viewportKey,
  paneFont,
  frame,
  onPasteFiles,
  localFilePaths,
  cardFocused,
  cardSolo,
  exited = false,
  pane,
  onViewers,
  visible: paneVisible = true,
  presented: panePresented = true,
  targetLoss,
  recovered = false,
  runtime,
}: TerminalObserverProps) {
  const { environmentId, terminalId: address } = reference;
  const client = useComputerClient(environmentId);
  const appearance = useAppearance();
  const fontSize = paneFont?.size ?? appearance.terminalFontSize;
  const fontFamily = terminalFontFamily(appearance.terminalFont);
  // Local core disconnected: keep last frame visible (dimmed by the workbench) and suppress this Pane's disconnect notice. Parent swaps key on recovery to remount and reconnect.
  const coreLink = useCoreLink();
  const state = useObserverState(runtime, coreLink.recoveries > 0 || recovered);
  const { status, grid, error: operationError, notice, recoveryGated } = state.view;
  const { connection, setStatus, setOperationError, setNotice } = state;
  const owned = runtime?.session;
  const { attempt, setAttempt, retry } = useTerminalRetry(owned, setStatus);
  const [imageError, setImageError] = useState("");
  const [canRedraw, setCanRedraw] = useState(false);
  const onThisComputer = useWorkbench().localEnvironmentId !== undefined;

  const reportViewers = useEffectEvent((viewers: readonly ControlHolder[]) => {
    setCanRedraw(connection.current?.localVt?.canRedraw() ?? false);
    onViewers?.(viewers);
  });

  // Viewport is hidden before the screen appears (cannot receive focus), so defer focus fulfillment until viewing starts.
  const windowRole = use(WindowSceneRole);
  const visible = paneVisible && windowRole === "active";
  const barPresented = panePresented && windowRole !== "hidden";
  // Keep drawing the source scene while opening a remote target, without foreground attention.
  const preparing = paneVisible && windowRole === "source";
  // Backing core or Machine target lost (SIGO-257/259): pause input and keep the last frame visible.
  const pausedByLoss = coreLink.lost || Boolean(targetLoss);
  const viewing = status === "viewing";
  useSeenAgent(inboxEntry, viewing && visible && !pausedByLoss && (!peek || peek.ready));
  const actionTarget = JSON.stringify([environmentId, reference.coreId, address, viewportKey]);
  const canUseTerminal = viewing && visible && !exited && !pausedByLoss;
  const passivePeek = Boolean(peek && !peek.takeControlOnOpen);
  const { host, viewport, attach, controls, atHistoryTop, historyTrimmed } = useTerminalViewport(
    canUseTerminal,
    actionTarget,
    passivePeek,
  );
  const keyboard = useTerminalKeyboardAccess(
    connection,
    viewport,
    visible && !exited && !targetLoss && (!peek || (!pausedByLoss && status !== "unavailable")),
    viewing,
    Boolean(peek),
  );
  const search = useTerminalSearch({
    target: actionTarget,
    active: canUseTerminal,
    viewport,
    focusOutput: keyboard.focusOutput,
  });
  const searchHint = useShortcutHint("terminal-search", keyboard.desktop);
  const fontCommand = { viewport, target: actionTarget, registered: canUseTerminal && !!paneFont };
  useShortcut("font-increase", () => paneFont?.increase(), {
    ...fontCommand,
    available: paneFont?.canIncrease ?? false,
  });
  useShortcut("font-decrease", () => paneFont?.decrease(), {
    ...fontCommand,
    available: paneFont?.canDecrease ?? false,
  });
  useShortcut("font-reset", () => paneFont?.reset(), {
    ...fontCommand,
    available: paneFont?.size !== undefined,
  });
  const attachClipboard = useTerminalClipboard(connection, viewport, {
    target: actionTarget,
    active: canUseTerminal,
    inputEnabled: keyboard.enabled,
    pasteFromOutput: passivePeek,
    localFiles: localFilePaths,
    onPasteFiles,
    report: setOperationError,
    reportImage: setImageError,
  });
  const attachViewport = useViewportAttachment(
    attach,
    attachClipboard,
    search.attach,
    keyboard.enabled,
  );
  const { focusHandlers, focusRequested } = useTerminalFocus({
    enterInput: keyboard.enter,
    reference,
    peek: Boolean(peek),
    viewport,
    pane,
    viewing,
    visible: visible && !preparing,
  });

  usePeekInput({
    peek,
    viewport,
    connection,
    canInput: Boolean(peek && visible && !exited && !pausedByLoss),
    connecting: status === "connecting",
    viewing,
    visible,
    enter: () => keyboard.enter(),
  });

  const ownSession = useTerminalConnection({
    peek,
    preparing,
    client,
    reference,
    title,
    computerName: coreLink.computerName,
    host,
    viewport,
    visible,
    coreLost: pausedByLoss || Boolean(peek && exited),
    recovery: coreLink.recoveries > 0 || recovered || attempt > 0,
    fontSize,
    fontFamily,
    // Runtime-owned panes never open their own connection.
    exited: exited || Boolean(runtime),
    attempt,
    setAttempt,
    ...state.own,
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

  // Adopt the runtime session while this card is mounted (ADR-0049).
  const anchor = useShellAdoption(owned, host, (anchorElement) => {
    if (!viewport.current || !anchorElement) return undefined;
    return {
      viewport: viewport.current,
      anchor: anchorElement,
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
  });

  const stores = useOptionalWorkbenchStores();
  useStandaloneTerminalTarget({
    stores,
    enabled: !peek && !runtime && !exited,
    reference,
    paneId: pane?.paneId,
    title,
    accessSignal: client.access?.signal,
    connection: state.own.connection,
    focus: () => enterInput(),
  });

  useShortcut("redraw-terminal", () => (session.current?.redraw() ? undefined : false), {
    registered: canUseTerminal,
    available: canRedraw,
    availableNow: () => session.current?.canRedraw() ?? false,
    target: actionTarget,
    viewport,
    unavailableReason: "Type in this terminal first to take control before redrawing.",
  });

  const theme = useResolvedTheme();
  const look = terminalLook(appearance, theme);
  useTerminalAppearance({
    session,
    connection,
    viewport,
    visible: visible || preparing,
    fontSize,
    fontFamily,
    cardFocused,
    cardSolo,
    look,
    theme,
    retry,
  });

  const [recoveringStream, setRecoveringStream] = useState(false);
  if (status === "closed" && !recoveringStream) setRecoveringStream(true);
  if (status !== "closed" && status !== "connecting" && recoveringStream)
    setRecoveringStream(false);

  const { reportInterruption, environmentInterrupted } = coreLink;
  const streamInterrupted =
    !exited && !targetLoss && (status === "closed" || status === "error" || recoveringStream);
  const retryRef = useEffectEvent(() => {
    if (!connection.current?.localVt?.retry?.()) retry();
  });
  useEffect(() => {
    if (!barPresented || !streamInterrupted || !reportInterruption || environmentInterrupted)
      return;
    reportInterruption(actionTarget, { failed: status === "error", retry: () => retryRef() });
    return () => reportInterruption(actionTarget, undefined);
  }, [
    actionTarget,
    barPresented,
    environmentInterrupted,
    reportInterruption,
    status,
    streamInterrupted,
  ]);
  const quiet =
    pausedByLoss ||
    Boolean(environmentInterrupted) ||
    (Boolean(reportInterruption) && streamInterrupted);
  const paneScope = resolvePaneStreamScope({ status, pausedByLoss, exited });
  useNoticeExpiry(notice, setNotice);
  const chrome = terminalChrome({
    status,
    grid,
    notice,
    exited,
    quiet,
    targetLoss,
    barPresented,
    onThisComputer,
    retry,
  });

  const view = (
    <section
      className="terminal-view"
      data-stream-interrupted={streamInterrupted || undefined}
      data-focus-requested={focusRequested ? "true" : undefined}
      aria-label={title}
      {...focusHandlers}
    >
      <TerminalStatusAlerts
        status={status}
        paneScope={paneScope}
        quiet={quiet || exited}
        exitedBeforeOpen={!peek && exited && status === "connecting"}
        linkInvalid={status === "unavailable" && !pausedByLoss && !exited && !peek?.retained}
        notice={imageError || operationError}
        onDismissNotice={() => (imageError ? setImageError("") : setOperationError(""))}
      />
      <div className="terminal-presentation">
        <div
          ref={viewport}
          inert={windowRole === "source"}
          className="terminal-viewport focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset"
          data-scene-address={address}
          data-scene-look={look}
          data-scene-font-size={fontSize}
          data-scene-font-family={fontFamily}
          data-lost={Boolean(targetLoss) || undefined}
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
        {!peek && canUseTerminal && panePresented && (
          <ExplainerPublicationConsentCorner
            client={client}
            coreId={reference.coreId}
            address={address}
            viewport={viewport}
            fallback={<TerminalExplainerRequests reference={reference} viewport={viewport} />}
          />
        )}
        {viewing && visible && !exited && (
          <TerminalHistoryBoundary atTop={atHistoryTop} trimmed={historyTrimmed} />
        )}
        <TerminalSearchControls
          search={search}
          showToggle={!peek && canUseTerminal && (cardFocused ?? true)}
          hint={searchHint}
        />
        {controls}
        {peek && !peek.ready && !exited && (viewing || status === "connecting") && <PeekLoading />}
      </div>
      {peek && chrome.footer}
    </section>
  );
  return frame ? frame(chrome, view) : view;
}

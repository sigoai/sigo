// Terminal observer session: draft binding, connection stream, input and clipboard control, and lifecycle state.
import { useStore } from "@sigo/state/react";
import { type ControlHolder, type TerminalGrid } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { TerminalPaneStatus } from "./environment/connection-scope.ts";
import { terminalFontSizeStore, terminalKeyBarPagesStore } from "./storage/preferences-storage.ts";
import type { TerminalClipboardOperation } from "./terminal-clipboard-operation.ts";
import type { DraftSelection } from "./terminal-draft-selection.ts";
import { terminalDraftTargetFromLink, useTerminalDraft } from "./terminal-drafts.ts";
import { useTerminalHistoryRecall } from "./terminal-history.ts";
import { useKeyboardFitGrid } from "./terminal-keyboard-fit.ts";
import { useTerminalClipboard } from "./terminal-observer-clipboard.ts";
import { useTerminalObserverConnection } from "./terminal-observer-connect.ts";
import { useObserverLifecycleEffects } from "./terminal-observer-effects.ts";
import { useFontPreviewSize, useTerminalFontGesture } from "./terminal-observer-font.ts";
import type { ObserverFrame } from "./terminal-observer-frame.ts";
import { useObserverGrid } from "./terminal-observer-grid.ts";
import { useTerminalInput } from "./terminal-observer-input.ts";
import { useTerminalObserverModel } from "./terminal-observer-model.ts";
import type { TerminalObserverProps } from "./terminal-observer-props.ts";
import {
  initialViewport,
  MobileTerminalResume,
  type DraftSubmission,
  type GridMetrics,
  type ObserverControlState,
  type Operation,
  type TerminalSurface,
  type Viewer,
} from "./terminal-observer-surface.ts";
import { usePhoneInputWay } from "./terminal-phone-input-way.ts";
import { TERMINAL_KEY_PAGES, type TerminalModes } from "./ui/index.ts";
import { DEFAULT_TERMINAL_MODES } from "./ui/index.ts";
import type { FlowReadingPosition } from "./ui/patterns/terminal-flow/reading-position.ts";
import type { TerminalFlowViewHandle } from "./ui/patterns/terminal-flow/TerminalFlowView.tsx";

export function useObserverSession(props: TerminalObserverProps) {
  const {
    link,
    environment,
    environmentState,
    active = true,
    draft: controlledDraft,
    setDraft: controlledSetDraft,
    setReplyUnconfirmed,
    clipboardFeedback,
    onAccessRequired,
    onViewing,
    reconnectToken = 0,
    tablet = false,
    keyboardInput = false,
    visible = true,
  } = props;
  const draftTarget = terminalDraftTargetFromLink(link);
  const [storedDraft, setStoredDraft] = useTerminalDraft(draftTarget, "terminal", {
    enabled: controlledDraft === undefined,
    accessSignal: environment.access?.signal,
  });
  const draft = controlledDraft ?? storedDraft;
  const setDraft = controlledSetDraft ?? setStoredDraft;
  const terminal = useRef<TerminalSurface>(null);
  const flowView = useRef<TerminalFlowViewHandle>(null);
  const readingPosition = useRef<FlowReadingPosition>(undefined);
  const getReadingPosition = () => readingPosition.current;
  const saveReadingPosition = (position: FlowReadingPosition) => {
    readingPosition.current = position;
  };
  const viewer = useRef<Viewer | undefined>(undefined);
  const attemptSeq = useRef(0);
  const clipboard = useRef<TerminalClipboardOperation | undefined>(undefined);
  const { pasteNotice, setPasteNotice, isCurrentPaste, rememberPaste } = clipboardFeedback;
  const draftSelection = useRef<DraftSelection | undefined>(undefined);
  const draftRevision = useRef(0);
  const [pasteSelection, setPasteSelection] = useState<DraftSelection>();
  function editDraft(text: string) {
    draftRevision.current += 1;
    setPasteSelection(undefined);
    setDraft(text);
  }
  const historyRecall = useTerminalHistoryRecall(draftTarget, draft, editDraft);
  useEffect(() => {
    if (!visible) clipboard.current?.cancel();
  }, [visible]);
  // Leaving the terminal (system back, swipe-back, Back to Spaces) cancels a pending paste.
  useEffect(() => () => clipboard.current?.cancel(), []);
  const metrics = useRef<GridMetrics | undefined>(undefined);
  const bounds = useRef<{ width: number; height: number }>(undefined);
  const waiting = useRef<((metrics: GridMetrics) => void) | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [viewport, setViewport] = useState(initialViewport);
  const [observedGrid, setObservedGrid] = useState<GridMetrics>();
  const fontSize = useStore(terminalFontSizeStore, (value) => value);
  const enabledKeyBarPageIds = useStore(terminalKeyBarPagesStore, (value) => value);
  const enabledKeyBarSet = new Set<string>(enabledKeyBarPageIds);
  const enabledKeyBarPages = TERMINAL_KEY_PAGES.filter((page) => enabledKeyBarSet.has(page.id));
  const { previewFontSize, setPreviewFontSize } = useFontPreviewSize();
  const [observerFrame, setObserverFrame] = useState<ObserverFrame>();
  const [status, setStatus] = useState<TerminalPaneStatus>("connecting");
  const [autoReconnect, setAutoReconnect] = useState(0);
  const [control, setControl] = useState<ObserverControlState>();
  /** Another device just typed: top notice shown for 10s. */
  const [otherInput, setOtherInput] = useState<{ holder?: ControlHolder | undefined }>();
  /** Another device typed while this device held control: bottom banner shown for 10s or until this device sends again. */
  const [lost, setLost] = useState<{ holder?: ControlHolder | undefined }>();
  const [operation, setOperation] = useState<Operation>();
  const [operationError, setOperationError] = useState("");
  /**
   * A send that left the draft in the box with Retry: rejected by Host daemon (control moved mid-send, SIGO-300, marked
   * "Unsent"), or an `Insert without Enter` whose outcome is unknown (Retry must not turn it into a send with Enter).
   */
  const [draftRetry, setDraftRetry] = useState<{
    submission: DraftSubmission;
    outcome: "rejected" | "unknown";
  }>();
  const [preferredGrid, setPreferredGrid] = useState<TerminalGrid>();
  const [scrollHistory, setScrollHistory] = useState(false);
  const {
    way: inputWay,
    directTyping,
    handoff,
    endHandoff,
    messageBox,
    switchInputWay,
    enterDirectTyping,
    observeScreen,
  } = usePhoneInputWay({
    target: draftTarget,
    tablet,
    focusTerminal: () => void terminal.current?.focusObservedInput?.().catch(() => false),
  });
  const [terminalModes, setTerminalModes] = useState<TerminalModes>(DEFAULT_TERMINAL_MODES);
  /** Latest native modes for async send paths that outlive the render that started them (image paste). */
  const latestModes = useRef<TerminalModes>(DEFAULT_TERMINAL_MODES);
  /** Extra height of the message box above one line (expanded, menus); the normal screen's PTY ignores it. */
  const inputGrowth = useRef(0);
  /** The grid that fits the frame with the message box at one line. */
  const [restLayout, setRestLayout] = useState<TerminalGrid>();
  /**
   * PTY size to request: `preferredGrid` fits the frame now; neither the keyboard nor a grown message box resizes the
   * normal screen.
   */
  const { grid: ptyGrid, bottomAligned } = useKeyboardFitGrid(
    preferredGrid,
    terminalModes.alternateScreen,
    restLayout,
  );
  /** Frame height, for bottom-aligning a PTY taller than the space left above the keyboard. */
  const [frameHeight, setFrameHeight] = useState(0);
  const resumeState = useRef<MobileTerminalResume>(undefined);
  /** Arrival timestamp of the latest real frame; frozen on disconnect as the displayed "Last frame" time without placeholder values. */
  const lastFrameAtRef = useRef<number>(undefined);
  const [lastFrameAt, setLastFrameAt] = useState<number>();
  /** Stream ended cleanly while access may have been revoked: run a lightweight join probe before deciding between disconnected and refused. */
  const [connectionProbe, setConnectionProbe] = useState(false);
  /** Allow one manual re-check after a terminal becomes unavailable; hide the futile Retry button if it fails a second time. */
  const unavailableTries = useRef(0);
  const [retryExhausted, setRetryExhausted] = useState(false);
  const [screenText, setScreenText] = useState<string>();
  const model = useTerminalObserverModel({
    status,
    lastFrameAt,
    environmentState,
    link,
    connectionProbe,
    active,
    visible,
    screenText,
    observerFrame,
    preferredGrid,
    scrollHistory,
    control,
    observedGrid,
    previewFontSize,
    terminalFontPoints: fontSize,
  });
  const {
    attaching,
    connectionInterrupted,
    failed,
    reconnectingWithFrame,
    connectionIssue,
    upstreamBlocked,
    identityMismatch,
    connectionNotice,
    inputBlocked,
    keysDuringReconnect,
    readingText,
    viewing,
    canRead,
    controlling,
    displayedFlow,
    colors,
    terminalColors,
    terminalElevation,
    baseFontPoints,
    fontScale,
  } = model;

  const fontGesture = useTerminalFontGesture(baseFontPoints !== undefined, setPreviewFontSize);
  const { measureGrid, measureGridForConnection, changeInputGrowth } = useObserverGrid({
    bounds,
    metrics,
    viewer,
    fontScale,
    inputGrowth,
    setPreferredGrid,
    setRestLayout,
  });

  const initializeConnectionGrid = useEffectEvent(measureGridForConnection);
  const accessRequired = useEffectEvent(onAccessRequired);

  const terminalInput = useTerminalInput({
    viewer,
    resumeState,
    clipboard,
    latestModes,
    draftTarget,
    link,
    draft,
    tablet,
    inputBlocked,
    keyboardInput,
    directTyping,
    active,
    visible,
    identityMismatch,
    readingText,
    ptyGrid,
    setControl,
    setOtherInput,
    setLost,
    setOperation,
    setOperationError,
    setDraftRetry,
    setDraft,
    setReplyUnconfirmed,
    enterDirectTyping,
  });

  const {
    syncControl,
    receiveControl,
    sendDraft,
    takeControl,
    runCommand,
    sendKeys,
    sendPanelKeys,
  } = terminalInput;

  const continueDirectInput = useEffectEvent(terminalInput.continueKeys);
  const controlChanged = useEffectEvent(receiveControl);
  // Observing stream tracks only the terminal address: reopening the same terminal may pass a new link object,
  // which must not trigger a reconnect or drop the take-control ack and in-flight send (SIGO-202 A3).
  const currentReference = useEffectEvent(() => link.reference);
  const currentVisible = useEffectEvent(() => visible);

  useTerminalObserverConnection({
    viewer,
    terminal,
    attemptSeq,
    resumeState,
    metrics,
    waiting,
    lastFrameAtRef,
    unavailableTries,
    ready,
    active,
    visible,
    identityMismatch,
    environment,
    environmentState,
    link,
    autoReconnect,
    reconnectToken,
    initializeConnectionGrid,
    currentVisible,
    currentReference,
    syncControl,
    controlChanged,
    continueDirectInput,
    accessRequired,
    setOperationError,
    setViewport,
    setStatus,
    setConnectionProbe,
    setControl,
    setOperation,
    setObservedGrid,
    setLastFrameAt,
    setRetryExhausted,
    setObserverFrame,
  });

  const terminalClipboard = useTerminalClipboard({
    viewer,
    clipboard,
    terminal,
    flowView,
    draftRevision,
    draftSelection,
    latestModes,
    draft,
    visible,
    readingText,
    status,
    setPasteNotice,
    setDraft,
    setPasteSelection,
    setScreenText,
    isCurrentPaste,
    rememberPaste,
    takeControl,
    syncControl,
  });

  useObserverLifecycleEffects(
    {
      active,
      visible,
      status,
      upstreamBlocked,
      connectionProbe,
      identityMismatch,
      viewing,
      otherInput,
      lost,
      readingText,
      controlling,
      ptyGrid,
      operation,
      lastFrameAtRef,
      viewer,
      fontScale,
      setAutoReconnect,
      setLastFrameAt,
      setOtherInput,
      setLost,
      setScreenText,
      measureGrid,
      runCommand,
    },
    environmentState,
    onAccessRequired,
    onViewing,
  );

  return {
    // Composer draft and history.
    draft,
    editDraft,
    historyRecall,
    pasteSelection,
    setPasteSelection,
    draftSelection,
    draftTarget,
    upstreamBlocked,
    connectionProbe,
    viewing,
    lastFrameAtRef,
    setAutoReconnect,
    setLastFrameAt,
    setOtherInput,
    setLost,
    runCommand,
    // Native surface and clipboard plumbing.
    active,
    visible,
    terminal,
    flowView,
    getReadingPosition,
    saveReadingPosition,
    viewer,
    clipboard,
    metrics,
    bounds,
    waiting,
    setReady,
    // Observed screen state.
    viewport,
    observedGrid,
    observerFrame,
    status,
    control,
    lost,
    otherInput,
    operation,
    operationError,
    draftRetry,
    preferredGrid,
    scrollHistory,
    setScrollHistory,
    terminalModes,
    latestModes,
    setTerminalModes,
    enabledKeyBarPages,
    ptyGrid,
    bottomAligned,
    frameHeight,
    setFrameHeight,
    lastFrameAt,
    retryExhausted,
    screenText,
    setScreenText,
    // Input surface and clipboard actions.
    inputWay,
    directTyping,
    handoff,
    endHandoff,
    messageBox,
    switchInputWay,
    observeScreen,
    sendDraft,
    sendKeys,
    sendPanelKeys,
    startPaste: terminalClipboard.startPaste,
    readScreen: terminalClipboard.readScreen,
    changeInputGrowth,
    measureGrid,
    // Derived model.
    attaching,
    connectionInterrupted,
    failed,
    reconnectingWithFrame,
    connectionIssue,
    connectionNotice,
    inputBlocked,
    keysDuringReconnect,
    readingText,
    canRead,
    controlling,
    displayedFlow,
    colors,
    terminalColors,
    terminalElevation,
    baseFontPoints,
    fontScale,
    identityMismatch,
    fontGesture,
    previewFontSize,
    // Clipboard feedback.
    pasteNotice,
  };
}

export type ObserverSession = ReturnType<typeof useObserverSession>;

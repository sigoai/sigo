// Terminal observer session: draft binding, connection stream, input and clipboard control, and lifecycle state.
import { useKeyedStore, useStore } from "@sigo/state/react";
import { type ControlHolder, type TerminalGrid } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { TerminalPaneStatus } from "./environment/connection-scope.ts";
import { terminalFontSizeStore, terminalKeyBarPagesStore } from "./storage/preferences-storage.ts";
import { terminalDraftTargetFromLink, useTerminalDraft } from "./terminal-drafts.ts";
import { useTerminalHistoryRecall } from "./terminal-history.ts";
import { useTerminalInputSurface } from "./terminal-input-surface.ts";
import { useKeyboardFitGrid } from "./terminal-keyboard-fit.ts";
import { useTerminalModifierKeys } from "./terminal-modifier-keys.ts";
import { useSizeClaim } from "./terminal-observer-claim.ts";
import { useTerminalClipboard } from "./terminal-observer-clipboard.ts";
import { useTerminalObserverConnection } from "./terminal-observer-connect.ts";
import { useObserverLifecycleEffects } from "./terminal-observer-effects.ts";
import { useFontPreviewSize, useTerminalFontGesture } from "./terminal-observer-font.ts";
import { useObserverGrid } from "./terminal-observer-grid.ts";
import { useTerminalInput } from "./terminal-observer-input.ts";
import { useTerminalObserverModel } from "./terminal-observer-model.ts";
import type { TerminalObserverProps } from "./terminal-observer-props.ts";
import { useObserverSessionRefs, useDraftEditing } from "./terminal-observer-session-refs.ts";
import {
  initialViewport,
  MobileTerminalResume,
  type DraftSubmission,
  type GridMetrics,
  type ObserverControlState,
  type Operation,
} from "./terminal-observer-surface.ts";
import { inputPaneKey, terminalInputPane } from "./terminal-pane-key.ts";
import {
  MAX_TERMINAL_PICTURES,
  terminalPictures,
  type TerminalPicture,
} from "./terminal-pictures.ts";
import { DEFAULT_TERMINAL_MODES, TERMINAL_KEY_PAGES, type TerminalModes } from "./ui/index.ts";

const NO_PICTURES: readonly TerminalPicture[] = [];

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
    visible = true,
  } = props;
  const draftTarget = terminalDraftTargetFromLink(link);
  const [storedDraft, setStoredDraft] = useTerminalDraft(draftTarget, "terminal", {
    enabled: controlledDraft === undefined,
    accessSignal: environment.access?.signal,
  });
  const draft = controlledDraft ?? storedDraft;
  const setDraft = controlledSetDraft ?? setStoredDraft;
  const { terminal, viewer, attemptSeq, clipboardRef, draftSelection, draftRevisionRef } =
    useObserverSessionRefs();
  const { pasteNotice, setPasteNotice } = clipboardFeedback;
  const { pasteSelection, setPasteSelection, editDraft } = useDraftEditing(
    draftRevisionRef,
    setDraft,
  );
  const historyRecall = useTerminalHistoryRecall(draftTarget, draft, editDraft);
  useEffect(() => {
    if (!visible) clipboardRef.current?.cancel();
  }, [visible, clipboardRef]);
  // Leaving the terminal (system back, swipe-back, Back to Terminals) cancels a pending paste.
  useEffect(() => () => clipboardRef.current?.cancel(), [clipboardRef]);
  const heldText = useRef("");
  const metrics = useRef<GridMetrics | undefined>(undefined);
  const bounds = useRef<{ width: number; height: number }>(undefined);
  const waiting = useRef<((metrics: GridMetrics) => void) | undefined>(undefined);
  const [viewport, setViewport] = useState(initialViewport);
  const [observedGrid, setObservedGrid] = useState<GridMetrics>();
  const fontSize = useStore(terminalFontSizeStore, (value) => value);
  const enabledKeyBarPageIds = useStore(terminalKeyBarPagesStore, (value) => value);
  const enabledKeyBarSet = new Set<string>(enabledKeyBarPageIds);
  const enabledKeyBarPages = TERMINAL_KEY_PAGES.filter((page) => enabledKeyBarSet.has(page.id));
  const { previewFontSize, setPreviewFontSize } = useFontPreviewSize();
  const [status, setStatus] = useState<TerminalPaneStatus>("connecting");
  const [autoReconnect, setAutoReconnect] = useState(0);
  const [control, setControl] = useState<ObserverControlState>();
  /** Another device just typed: top notice shown for 10s. */
  const [otherInput, setOtherInput] = useState<{ holder?: ControlHolder | undefined }>();
  /** Another device typed while this device held control: bottom banner shown for 10s or until this device sends again. */
  const [lost, setLost] = useState<{ holder?: ControlHolder | undefined }>();
  const [operation, setOperation] = useState<Operation>();
  const [operationError, setOperationError] = useState("");
  /** Host daemon rejected the last send (control moved mid-send, SIGO-300): the draft stays, marked "Unsent". */
  const [rejectedDraft, setRejectedDraft] = useState<DraftSubmission>();
  const [preferredGrid, setPreferredGrid] = useState<TerminalGrid>();
  const [scrollHistory, setScrollHistory] = useState(false);
  const inputSurface = useTerminalInputSurface({ target: draftTarget, terminal });
  /** The history is on screen instead of the last line. */
  const [scrolledUp, setScrolledUp] = useState(false);
  const scrollToEnd = () => void terminal.current?.scrollToEnd?.();
  // A page covered by another one keeps its state but takes no keys.
  const terminalTakesKeys = visible && !inputSurface.messageBoxOpen;
  const [terminalModes, setTerminalModes] = useState<TerminalModes>(DEFAULT_TERMINAL_MODES);
  /** Latest native modes for async send paths that outlive the render that started them (image paste). */
  const latestModes = useRef<TerminalModes>(DEFAULT_TERMINAL_MODES);
  /** PTY size to request: `preferredGrid` fits the frame now; the keyboard only resizes a full-screen program. */
  const { grid: ptyGrid, bottomAligned } = useKeyboardFitGrid(
    preferredGrid,
    terminalModes.alternateScreen,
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
    colors,
    terminalColors,
    terminalElevation,
    baseFontPoints,
    fontScale,
  } = model;

  const fontGesture = useTerminalFontGesture(baseFontPoints !== undefined, setPreviewFontSize);
  const { ready, measureGrid, initializeConnection } = useObserverGrid({
    bounds,
    metrics,
    viewer,
    fontScale,
    setPreferredGrid,
  });

  const initializeConnectionGrid = useEffectEvent(initializeConnection);
  const accessRequired = useEffectEvent(onAccessRequired);

  const terminalInput = useTerminalInput({
    viewer,
    resumeState,
    clipboard: clipboardRef,
    heldText,
    latestModes,
    draftTarget,
    link,
    draft,
    inputBlocked,
    terminalTakesKeys,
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
    setRejectedDraft,
    onDraftSent: () => {
      inputSurface.closeMessageBox();
      if (scrolledUp) scrollToEnd();
    },
    setDraft,
    setReplyUnconfirmed,
  });

  const { syncControl, receiveControl, sendDraft, runCommand, sendKeys, sendPanelKeys } =
    terminalInput;

  const opening = useSizeClaim({
    watching: active && visible,
    control,
    status,
    ptyGrid,
    observedGrid,
    typing: inputSurface.keyboardUp && !inputSurface.messageBoxOpen,
    claimSize: terminalInput.claimSize,
    onAnswered: () => {
      if (viewer.current) terminalInput.continueInput(viewer.current);
    },
  });

  const modifierKeys = useTerminalModifierKeys({
    latestModes,
    sendPanelKeys: (bytes) => {
      if (scrolledUp) scrollToEnd();
      sendPanelKeys(bytes);
      void terminal.current?.hostSentKey?.(bytes.length === 1 && bytes[0] === 0x0d);
    },
  });

  const continueDirectInput = useEffectEvent(terminalInput.continueInput);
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
  });

  const pictures =
    useKeyedStore(
      terminalPictures.byPane,
      inputPaneKey(terminalInputPane(draftTarget)),
      (list) => list,
    ) ?? NO_PICTURES;
  function addPicture(picture: Omit<TerminalPicture, "id">) {
    if (!terminalPictures.add(draftTarget, picture))
      setPasteNotice(`A message can have up to ${String(MAX_TERMINAL_PICTURES)} pictures.`);
  }
  const terminalClipboard = useTerminalClipboard({
    clipboard: clipboardRef,
    terminal,
    draftRevision: draftRevisionRef,
    draftSelection,
    draft,
    visible,
    readingText,
    setPasteNotice,
    setDraft,
    addPicture,
    setPasteSelection,
    setScreenText,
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
    // Message box draft and history.
    draft,
    pictures,
    addPicture,
    removePicture: (id: string) => terminalPictures.remove(draftTarget, id),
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
    viewer,
    clipboard: clipboardRef,
    metrics,
    bounds,
    waiting,
    // Observed screen state.
    viewport,
    observedGrid,
    status,
    control,
    lost,
    otherInput,
    operation,
    operationError,
    rejectedDraft,
    preferredGrid,
    scrollHistory,
    setScrollHistory,
    terminalModes,
    latestModes,
    setTerminalModes,
    enabledKeyBarPages,
    scrolledUp,
    setScrolledUp,
    scrollToEnd,
    ptyGrid,
    bottomAligned,
    frameHeight,
    setFrameHeight,
    lastFrameAt,
    retryExhausted,
    screenText,
    setScreenText,
    // Input surface and clipboard actions.
    inputSurface,
    terminalTakesKeys,
    modifierKeys,
    sendKeys,
    holdInput: terminalInput.holdInput,
    finishHeld: terminalInput.finishHeld,
    sendDraft,
    claimSize: terminalInput.claimSize,
    startPaste: terminalClipboard.startPaste,
    readScreen: terminalClipboard.readScreen,
    measureGrid,
    // Derived model.
    opening,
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
    setPasteNotice,
  };
}

export type ObserverSession = ReturnType<typeof useObserverSession>;

import { useStore } from "@sigo/state/react";
import { type ControlHolder, type TerminalGrid } from "@sigo/terminals/contract";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  AccessibilityInfo,
  AppState,
  BackHandler,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { GestureDetector, usePinchGesture } from "react-native-gesture-handler";

import type { TerminalPaneStatus } from "./environment/connection-scope.ts";
import type { EnvironmentConnection } from "./environment/connection.ts";
import type { MobileEnvironmentProjectionState } from "./environment/environment-projection.ts";
import type { AccessRefusal } from "./environment/join.ts";
import { usePageHeader } from "./page-header/page-header-slot.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  terminalFontSizeStore,
  terminalKeyBarPagesStore,
} from "./storage/preferences-storage.ts";
import type { TerminalClipboardOperation } from "./terminal-clipboard-operation.ts";
import { TerminalConnectionBanner } from "./terminal-connection-banner.tsx";
import type { DraftSelection } from "./terminal-draft-selection.ts";
import { terminalDraftTargetFromLink, useTerminalDraft } from "./terminal-drafts.ts";
import { TerminalHistoryKeys } from "./terminal-history-keys.tsx";
import { terminalHistory, useTerminalHistoryRecall } from "./terminal-history.ts";
import { useKeyboardFitGrid } from "./terminal-keyboard-fit.ts";
import type { TerminalLink, TerminalPlace } from "./terminal-link.ts";
import { useTerminalClipboard } from "./terminal-observer-clipboard.ts";
import { useTerminalObserverConnection } from "./terminal-observer-connect.ts";
import type { ObserverFrame } from "./terminal-observer-frame.ts";
import { useTerminalInput } from "./terminal-observer-input.ts";
import { useTerminalObserverModel } from "./terminal-observer-model.ts";
import { terminalObserverStyles as styles } from "./terminal-observer-styles.ts";
import {
  fitsGrid,
  initialViewport,
  MobileTerminalResume,
  NativeTerminal,
  type DraftSubmission,
  type GridMetrics,
  type ObserverControlState,
  type Operation,
  type TerminalSurface,
  type Viewer,
} from "./terminal-observer-surface.ts";
import { holderLabel, TerminalOtherInput } from "./terminal-other-input.tsx";
import { usePhoneInputWay } from "./terminal-phone-input-way.ts";
import { TerminalSystemPaste } from "./terminal-system-paste.tsx";
import { TerminalToolsMenu, useTerminalTools } from "./terminal-tools-menu.tsx";
import { TerminalViewportScroll } from "./terminal-viewport-scroll.tsx";
import {
  Button,
  Callout,
  ChatComposer,
  decodeTerminalModes,
  DEFAULT_TERMINAL_MODES,
  Divider,
  StatePanel,
  Tag,
  TerminalKeyBar,
  TERMINAL_KEY_PAGES,
  type TerminalModes,
} from "./ui/index.ts";
import type { FlowReadingPosition } from "./ui/patterns/terminal-flow/reading-position.ts";
import {
  TerminalFlowView,
  type TerminalFlowViewHandle,
} from "./ui/patterns/terminal-flow/TerminalFlowView.tsx";
import { BrandLoadingMark } from "./ui/primitives/brand-loading-mark/BrandLoadingMark.tsx";

export function TerminalObserver({
  link,
  environment,
  environmentState,
  active = true,
  place,
  hint,
  draft: controlledDraft,
  setDraft: controlledSetDraft,
  replyUnconfirmed,
  setReplyUnconfirmed,
  clipboardFeedback,
  onAccessRequired,
  onViewing,
  onRetry,
  reconnectToken = 0,
  pageHeader,
  onSpaces,
  tablet = false,
  headerHidden = false,
  keyboardInput = false,
  visible = true,
  onTerminalModes,
}: {
  link: TerminalLink;
  environment: EnvironmentConnection;
  /** Connection and four-scope status from the shared Environment projection stream; falls back to the single-pane observing stream when omitted. */
  environmentState?: MobileEnvironmentProjectionState | undefined;
  /** Whether this view is visible in the foreground; when false, aborts the observing stream to save power while keeping the native view mounted with the last frame. */
  active?: boolean | undefined;
  /** Actual working directory and computer name; subtitle falls back to address and core when absent. */
  place?: TerminalPlace | undefined;
  /** Verification hint shown when opened from Inbox. */
  hint?: string | undefined;
  /** Optional controlled composer draft; when omitted, TerminalObserver binds to the in-memory terminal draft store. */
  draft?: string | undefined;
  setDraft?: Dispatch<SetStateAction<string>> | undefined;
  replyUnconfirmed: boolean;
  setReplyUnconfirmed: (unconfirmed: boolean) => void;
  clipboardFeedback: {
    isCurrentPaste: (paste: TerminalClipboardOperation) => boolean;
    rememberPaste: (paste: TerminalClipboardOperation) => void;
    pasteNotice: string;
    setPasteNotice: (message: string) => void;
  };
  /** Environment no longer accepts this device: includes refusal reason; treated as "credentials not accepted" when only 401 is given. */
  onAccessRequired: (reason?: AccessRefusal) => void;
  onViewing?: ((viewing: boolean) => void) | undefined;
  /** User tapped "Reconnect"; keeps this component mounted and preserves the native frame while re-establishing the observing stream. */
  onRetry: () => void;
  /** Incremented on each user reconnect to trigger stream reattachment without changing key, keeping the previous frame in the native view. */
  reconnectToken?: number | undefined;
  /**
   * Native bar (title, place subtitle, view switch) from the shell; the observer adds `More` and declares it to the
   * stack host (phone stack, or the iPad detail column).
   */
  pageHeader?: PageHeader | undefined;
  /** Phone recovery action "Back to Spaces" on the unavailable / identity-mismatch banner; omitted on iPad where the sidebar stays visible. */
  onSpaces?: (() => void) | undefined;
  /** iPad right pane: no phone key bar or Spaces recovery jump (the sidebar stays visible). */
  tablet?: boolean;
  /** Phone landscape with the keyboard open: the bar is hidden (see `pageHeader.hidden`) and More moves to a compact row. */
  headerHidden?: boolean;
  /**
   * Direct key input in the terminal view after taking control (iPad split view): native expo-libghostty encodes
   * hardware keyboard events (including ctrl/alt) and tap-triggered software keyboard input into terminal bytes over
   * the same control channel. Phones open the native text input only in Direct typing (SIGO-717).
   */
  keyboardInput?: boolean;
  visible?: boolean;
  /**
   * Screen and input modes reported by the native terminal view, including whether a full-screen program holds the
   * alternate screen. Called once after the first replay is parsed and then on every change.
   */
  onTerminalModes?: ((modes: TerminalModes) => void) | undefined;
}) {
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
  const [previewFontSize, setPreviewFontSize] = useState<number>();
  const pinch = useRef<{ start: number; current: number }>(undefined);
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

  // A terminal stream can close while the computer's directory connection stays healthy.
  useEffect(() => {
    if (!active || !visible || status !== "disconnected" || upstreamBlocked || connectionProbe)
      return;
    const timer = setTimeout(() => setAutoReconnect((current) => current + 1), 1_000);
    return () => clearTimeout(timer);
  }, [active, visible, status, upstreamBlocked, connectionProbe]);

  const accessRequired = useEffectEvent(onAccessRequired);
  const prevUpstreamBlocked = useRef(false);
  const lastEnvRecoveries = useRef(environmentState?.recoveries ?? 0);

  // Freeze the last-frame timestamp when an upstream issue becomes blocking so the banner shows the real HH:MM.
  useEffect(() => {
    if (upstreamBlocked && lastFrameAtRef.current !== undefined) {
      setLastFrameAt(lastFrameAtRef.current);
    }
  }, [upstreamBlocked]);

  // Route immediately to the refusal screen and stop observing when device access is revoked; forbid further input or reads.
  useEffect(() => {
    if (environmentState?.phase !== "refused") return;
    const reason =
      environmentState.refusal === "approval_denied" ? "grant_rejected" : environmentState.refusal;
    accessRequired(reason);
  }, [environmentState?.phase, environmentState?.refusal]);

  // When an upstream fault (local core unreachable, Machine target offline, or Environment transport drop) recovers, auto-reattach without remounting the native view.
  useEffect(() => {
    const wasBlocked = prevUpstreamBlocked.current;
    prevUpstreamBlocked.current = upstreamBlocked;
    const nextRecoveries = environmentState?.recoveries ?? 0;
    const envRecovered = nextRecoveries !== lastEnvRecoveries.current;
    lastEnvRecoveries.current = nextRecoveries;

    if (!active || identityMismatch || status === "unavailable") return;
    if ((wasBlocked && !upstreamBlocked) || (envRecovered && status !== "observing")) {
      setAutoReconnect((current) => current + 1);
    }
  }, [active, environmentState?.recoveries, identityMismatch, status, upstreamBlocked]);

  const reportViewing = useEffectEvent((value: boolean) => onViewing?.(value));
  useEffect(() => {
    reportViewing(viewing);
    return () => reportViewing(false);
  }, [viewing]);

  function frameGrid(extraHeight = 0): TerminalGrid | undefined {
    const frame = bounds.current;
    const cells = metrics.current;
    const cols = frame && cells ? Math.floor(frame.width / (cells.cellWidth * fontScale)) : 0;
    const rows =
      frame && cells
        ? Math.floor((frame.height + extraHeight) / (cells.cellHeight * fontScale))
        : 0;
    return cols > 0 && rows > 0 ? { cols, rows } : undefined;
  }

  function measureGridForConnection(connection: Viewer | undefined) {
    const grid = frameGrid();
    if (connection) {
      if (grid) connection.preferredGrid = grid;
      else delete connection.preferredGrid;
    }
    return grid;
  }

  function measureGrid() {
    const grid = measureGridForConnection(viewer.current);
    setPreferredGrid((current) => (grid && fitsGrid(current, grid) ? current : grid));
    const rest = frameGrid(inputGrowth.current);
    setRestLayout((current) => (rest && fitsGrid(current, rest) ? current : rest));
  }

  function changeInputGrowth(points: number) {
    if (inputGrowth.current === points) return;
    inputGrowth.current = points;
    measureGrid();
  }

  const measureFontGrid = useEffectEvent(measureGrid);
  const initializeConnectionGrid = useEffectEvent(measureGridForConnection);
  useLayoutEffect(() => {
    measureFontGrid();
  }, [fontScale]);

  const fontGesture = usePinchGesture({
    enabled: baseFontPoints !== undefined,
    runOnJS: true,
    onActivate: () => {
      const start = terminalFontSizeStore.getState();
      pinch.current = { start, current: start };
      setPreviewFontSize(start);
    },
    onUpdate: ({ scale }) => {
      const gesture = pinch.current;
      if (!gesture) return;
      gesture.current = Math.min(
        MAX_TERMINAL_FONT_SIZE,
        Math.max(MIN_TERMINAL_FONT_SIZE, Math.round(gesture.start * scale)),
      );
      setPreviewFontSize(gesture.current);
    },
    onFinalize: ({ canceled }) => {
      const gesture = pinch.current;
      pinch.current = undefined;
      setPreviewFontSize(undefined);
      if (gesture && !canceled && gesture.start !== gesture.current) {
        terminalFontSizeStore.setState(gesture.current);
      }
    },
  });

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

  // Terminal view covered by Home or returned to foreground: report visibility to Host daemon (invisible mounts do not take control, ADR-0016 amendment).
  useEffect(() => {
    viewer.current?.channel?.setVisible(visible);
  }, [visible]);

  const resizeToFit = useEffectEvent((grid: TerminalGrid) => {
    if (!fitsGrid(viewer.current?.targetGrid, grid)) void runCommand({ kind: "resize", ...grid });
  });

  useEffect(() => {
    if (!controlling || !ptyGrid || operation) return;
    const timer = setTimeout(() => resizeToFit(ptyGrid), 150);
    return () => clearTimeout(timer);
  }, [controlling, ptyGrid, operation]);

  useEffect(() => {
    if (otherInput && AppState.currentState === "active")
      AccessibilityInfo.announceForAccessibility(
        `${holderLabel(otherInput.holder)} just typed; layout now follows the other device's size`,
      );
  }, [otherInput]);

  useEffect(() => {
    if (!otherInput) return;
    const timer = setTimeout(() => setOtherInput(undefined), 10_000);
    return () => clearTimeout(timer);
  }, [otherInput]);

  useEffect(() => {
    if (!lost) return;
    const timer = setTimeout(() => setLost(undefined), 10_000);
    return () => clearTimeout(timer);
  }, [lost]);

  useEffect(() => {
    if (!readingText) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      setScreenText(undefined);
      return true;
    });
    return () => back.remove();
  }, [readingText]);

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

  const { startPaste, readScreen } = terminalClipboard;

  const sendDisabled = inputBlocked;
  // Editable composer shows only while observing or during recoverable disconnects/reconnection; never show an
  // editable input when the terminal is unavailable or remote identity mismatches. Keep any existing draft
  // read-only and note it will not replay; hide the composer completely when no draft exists in those states.
  const unavailable = status === "unavailable";
  const bannerVisible = connectionNotice === "reconnecting" || connectionNotice === "warning";
  const showCenteredLoading = attaching && lastFrameAt === undefined && !connectionInterrupted;
  const loadingLabel = "Opening terminal...";
  const composerVisible =
    (!unavailable &&
      !identityMismatch &&
      (status === "observing" || reconnectingWithFrame || Boolean(connectionIssue?.blocking))) ||
    draft !== "";
  const composerReadOnly = (unavailable || identityMismatch) && draft !== "";
  const showUnsentDraftNotice = connectionNotice === "warning" && draft !== "";
  const draftNotice = showUnsentDraftNotice ? (
    <View testID="terminal-draft-notice" className="px-1">
      <Text className="text-label text-fg-muted">
        {status === "unavailable"
          ? "Draft kept here. This terminal is no longer available—return to Spaces to reopen it and check the screen. The draft will not be replayed automatically."
          : identityMismatch
            ? "Draft kept here. This remote machine's identity changed—return to Spaces to check the target before continuing. The draft will not be replayed automatically."
            : "Draft kept. After reconnecting, check the latest frame before sending. Keys that were not delivered are not replayed automatically."}
      </Text>
    </View>
  ) : undefined;
  // Reply rejected (SIGO-300): guaranteed not written to terminal; keep draft and allow Retry. An insert whose
  // outcome is unknown keeps the draft too, and its Retry inserts again without Enter.
  const rejected = draftRetry?.outcome === "rejected";
  const retryNotice =
    !draftNotice && draftRetry && draft !== "" ? (
      <View
        testID={rejected ? "terminal-draft-rejected" : "terminal-draft-unconfirmed"}
        className="gap-1 px-1"
      >
        <View className="flex-row items-center justify-between gap-2">
          <Tag tone="warning">{rejected ? "Unsent" : "Unconfirmed"}</Tag>
          {status === "observing" && (
            <Button
              size="regular"
              variant="secondary"
              onPress={() => sendDraft(draftRetry.submission.enter)}
            >
              Retry
            </Button>
          )}
        </View>
        <Text className="text-label text-fg-muted">
          {rejected
            ? "Control moved to another device while sending, so the reply was not written to the terminal. Draft kept—check the screen and tap Retry."
            : "Could not confirm whether the text was inserted. Draft kept—check the terminal, then tap Retry to insert it again without Enter."}
        </Text>
      </View>
    ) : undefined;
  // Phone bottom row (decision 0129 section 4): the input switch and the key bar, shown with the keyboard up or down.
  const keyBar =
    !tablet && ((status === "observing" && !sendDisabled) || keysDuringReconnect) ? (
      <TerminalKeyBar
        disabled={
          !keysDuringReconnect &&
          (control === undefined || (!controlling && preferredGrid === undefined))
        }
        modes={terminalModes}
        pages={enabledKeyBarPages}
        onKeys={sendPanelKeys}
        inputSwitch={{ way: inputWay, onPress: switchInputWay }}
      />
    ) : undefined;
  const composerHeader = draftNotice ?? retryNotice;

  const tools = useTerminalTools({
    address: link.reference.address,
    coreId: link.reference.coreId,
    href: link.href,
    folder: place?.folder,
    computer: place?.computer,
    canRead,
    canToggleHistory:
      status === "observing" && (!displayedFlow || observerFrame?.historyTruncated === true),
    historyOn: scrollHistory,
    onReadScreen: () => void readScreen(),
    onToggleHistory: () => setScrollHistory((current) => !current),
  });
  const notice =
    !failed && otherInput ? (
      <Tag tone="neutral">{`${holderLabel(otherInput.holder)} just typed`}</Tag>
    ) : undefined;
  // Native bar (phone stack and iPad detail column): title, view switch, and `More` (design decision 0126).
  const nativeBar =
    pageHeader === undefined
      ? undefined
      : {
          ...pageHeader,
          right: [
            {
              kind: "button" as const,
              icon: "ellipsis-horizontal" as const,
              accessibilityLabel: "More",
              testID: `${tools.testID}-button`,
              onPress: tools.open,
            },
          ],
        };
  usePageHeader(nativeBar);

  return (
    <View style={styles.observer}>
      <View
        style={styles.observer}
        accessibilityElementsHidden={readingText}
        importantForAccessibility={readingText ? "no-hide-descendants" : "auto"}
      >
        {headerHidden ? (
          // Landscape + keyboard hides the native bar while keeping "More" so screen text, history, and copy stay reachable.
          <View style={[styles.compactHeader, { backgroundColor: terminalColors.background }]}>
            <TerminalToolsMenu tools={tools} />
          </View>
        ) : (
          (notice !== undefined || tools.feedback !== null) && (
            // Content below the native bar: "X just typed" and copy feedback (IOSTerminal note row).
            <View style={styles.noticeRow}>
              {notice}
              {tools.feedback}
            </View>
          )
        )}
        {tools.sheet}
        {hint !== undefined && (
          <View style={styles.hint}>
            <Text className="text-label text-fg-muted">{hint}</Text>
          </View>
        )}
        {bannerVisible && (
          <TerminalConnectionBanner
            issue={
              connectionIssue ?? {
                kind:
                  status === "failed"
                    ? "failed"
                    : status === "unavailable"
                      ? "unavailable"
                      : "disconnected",
              }
            }
            lastFrameAt={lastFrameAt}
            reconnecting={connectionNotice === "reconnecting"}
            retryExhausted={retryExhausted}
            onRetry={onRetry}
            onSpaces={
              tablet
                ? undefined
                : onSpaces &&
                  (() => {
                    clipboard.current?.cancel();
                    onSpaces();
                  })
            }
          />
        )}
        {pasteNotice && (
          <View style={styles.alertRow}>
            <Callout tone="warning" alert testID="terminal-paste-notice">
              {pasteNotice}
            </Callout>
          </View>
        )}
        {operationError && (
          <View style={styles.alertRow}>
            <Callout tone="destructive" alert testID="terminal-operation-error">
              {operationError}
            </Callout>
          </View>
        )}
        {replyUnconfirmed && (status !== "observing" || operation !== "send") && (
          <View style={styles.alertRow}>
            <Callout tone="warning" alert testID="terminal-reply-unconfirmed">
              Could not confirm whether the reply was delivered. Check the terminal first.
            </Callout>
          </View>
        )}
        {/* Fixed key: conditional sibling banners/alerts must not cause React to remount the native terminal and lose the last frame. */}
        <View key="terminal-frame" testID="terminal-frame" style={styles.terminalFrame}>
          <GestureDetector gesture={fontGesture}>
            <View style={[styles.terminalPane, { backgroundColor: terminalColors.background }]}>
              <TerminalViewportScroll
                grid={
                  !displayedFlow &&
                  ((status === "observing" && !controlling) || reconnectingWithFrame)
                    ? observedGrid && {
                        cols: observedGrid.cols,
                        cellWidth: observedGrid.cellWidth * fontScale,
                      }
                    : undefined
                }
                onLayout={({ nativeEvent }) => {
                  bounds.current = nativeEvent.layout;
                  setFrameHeight(nativeEvent.layout.height);
                  measureGrid();
                }}
                covered={displayedFlow !== undefined}
              >
                <ScrollView
                  nestedScrollEnabled
                  pinchGestureEnabled={false}
                  scrollEnabled={!scrollHistory}
                >
                  <View
                    style={{
                      width: viewport.width * fontScale,
                      height: viewport.height * fontScale,
                      // Keyboard up (decision 0128 section 7): bottom-align so the cursor row and the last lines stay
                      // visible above the input rows.
                      ...(bottomAligned && {
                        marginTop: Math.min(0, frameHeight - viewport.height * fontScale),
                      }),
                    }}
                  >
                    <NativeTerminal
                      // Hardware keys may queue while the current terminal stream reconnects.
                      readOnly={
                        !(keyboardInput || directTyping || handoff) ||
                        (sendDisabled && !keysDuringReconnect)
                      }
                      // Core answers terminal queries on behalf of mobile clients.
                      allowTerminalReplies={false}
                      onInput={({ nativeEvent }) => sendKeys(nativeEvent.data)}
                      // Terminal palette follows the device-local terminal scheme (or active appearance when set to "theme").
                      theme={{
                        background: terminalColors.background,
                        foreground: terminalColors.foreground,
                        cursorColor: terminalColors.foreground,
                        palette: terminalColors.ansi,
                      }}
                      style={[
                        viewport,
                        {
                          position: "absolute",
                          transform: [{ scale: fontScale }],
                          transformOrigin: "top left",
                        },
                      ]}
                      ref={terminal}
                      onResize={({ nativeEvent }) => {
                        if (
                          !(
                            nativeEvent.cellWidth > 0 &&
                            nativeEvent.cellHeight > 0 &&
                            nativeEvent.pixel > 0
                          )
                        )
                          return;
                        metrics.current = nativeEvent;
                        waiting.current?.(nativeEvent);
                        measureGrid();
                        setReady(true);
                      }}
                      onTextSelection={({ nativeEvent }) => setScreenText(nativeEvent.text)}
                      onTerminalModes={({ nativeEvent }) => {
                        const modes = decodeTerminalModes(nativeEvent);
                        if (!modes) return;
                        latestModes.current = modes;
                        setTerminalModes(modes);
                        // Full-screen programs switch the pane to Direct typing (SIGO-719).
                        observeScreen(modes.alternateScreen);
                        onTerminalModes?.(modes);
                      }}
                    />
                  </View>
                </ScrollView>
              </TerminalViewportScroll>
              {displayedFlow && observedGrid && preferredGrid && baseFontPoints !== undefined && (
                <TerminalFlowView
                  ref={flowView}
                  getReadingPosition={getReadingPosition}
                  saveReadingPosition={saveReadingPosition}
                  pixel={observedGrid.pixel}
                  flow={displayedFlow}
                  cellWidth={observedGrid.cellWidth * fontScale}
                  cellHeight={observedGrid.cellHeight * fontScale}
                  fontPoints={Math.min(baseFontPoints, observedGrid.cellWidth / 0.6) * fontScale}
                  visibleRows={preferredGrid.rows}
                  background={terminalColors.background}
                  foreground={terminalColors.foreground}
                  onReadText={(text) => {
                    clipboard.current?.cancel();
                    setScreenText(text);
                  }}
                  {...((keyboardInput || directTyping) &&
                    !sendDisabled && {
                      onFocusInput: () => {
                        void terminal.current?.focusObservedInput?.().catch(() => undefined);
                      },
                    })}
                />
              )}
              {lastFrameAt !== undefined && bannerVisible && (
                // Native terminal is a Metal surface: do not apply opacity to its container (prevents rendering); dim with a matching translucent scrim.
                <View
                  testID="terminal-frame-scrim"
                  pointerEvents="none"
                  style={[
                    StyleSheet.absoluteFill,
                    styles.frameScrim,
                    { backgroundColor: terminalColors.background },
                  ]}
                />
              )}
              {previewFontSize !== undefined && (
                <View pointerEvents="none" style={styles.zoomOverlay}>
                  <View
                    testID="terminal-font-size"
                    className="items-center gap-0.5 rounded-banner bg-surface-tooltip px-5 py-3"
                    style={{ boxShadow: terminalElevation.overlay }}
                  >
                    <Text className="text-headline font-semibold tabular-nums text-fg-on-tooltip">
                      {`${previewFontSize} pt`}
                    </Text>
                    <Text className="text-caption text-fg-on-tooltip opacity-80">
                      This phone only
                    </Text>
                  </View>
                </View>
              )}
            </View>
          </GestureDetector>
          {showCenteredLoading && (
            <View
              testID="terminal-loading"
              accessible
              accessibilityLabel={loadingLabel}
              accessibilityRole="progressbar"
              accessibilityLiveRegion="polite"
              accessibilityState={{ busy: true }}
              style={[StyleSheet.absoluteFill, { backgroundColor: terminalColors.background }]}
              className="items-center justify-center gap-4"
            >
              <BrandLoadingMark size="centered" active={active && visible} />
              <Text className="text-body text-fg-muted">{loadingLabel}</Text>
            </View>
          )}
          {(status === "failed" || unavailable) && lastFrameAt === undefined && (
            <View
              style={[
                StyleSheet.absoluteFill,
                styles.emptyFrame,
                { backgroundColor: terminalColors.background },
              ]}
            >
              <StatePanel
                fill
                testID="terminal-no-frame"
                title="No terminal frame yet"
                message={
                  status === "unavailable"
                    ? "This terminal link is no longer available and there is no previous frame to show. Return to Spaces to reopen it."
                    : "Initial connection failed and there is no previous frame to show. Check the computer and network, then reconnect."
                }
              />
            </View>
          )}
        </View>
        {lost && <TerminalOtherInput holder={lost.holder} />}
        {composerVisible && (
          <TerminalHistoryKeys
            enabled={historyRecall.enabled && !composerReadOnly && !directTyping}
            onKey={historyRecall.step}
          >
            <ChatComposer
              testID="terminal-composer"
              value={draft}
              onChangeText={editDraft}
              selection={pasteSelection}
              onSelectionChange={({ nativeEvent }) => {
                draftSelection.current = nativeEvent.selection;
                setPasteSelection(undefined);
              }}
              readOnly={composerReadOnly}
              {...(showUnsentDraftNotice && { statusLabel: "Unsent" })}
              placeholder={
                unavailable
                  ? "Terminal unavailable; draft will not be sent"
                  : identityMismatch
                    ? "Remote machine identity changed; draft will not be sent"
                    : sendDisabled
                      ? "Available once reconnected"
                      : controlling
                        ? "Message"
                        : "Message · sending takes control"
              }
              inputRef={messageBox}
              onFocus={endHandoff}
              // Hidden only while the switch back is on screen; a kept draft stays visible while disconnected.
              inputHidden={directTyping && keyBar !== undefined}
              // Line and expanded heights over one draft on phones (decision 0128 section 5): Return sends at line
              // height and inserts a newline when expanded. iPad keeps one shape: Return sends a single-line draft.
              // The answer-chip slot (`answers`) stays empty until chips ship (decision 0129 section 9).
              returnSends={!tablet || !draft.includes("\n")}
              expandable={!tablet}
              onInputGrowth={changeInputGrowth}
              allowEmptySend={!tablet}
              onSend={() => sendDraft()}
              {...(!tablet &&
                draft !== "" && {
                  sendOptions: [
                    {
                      label: "Insert without Enter",
                      detail: "Then type in terminal",
                      onPress: () => sendDraft(false),
                    },
                  ],
                })}
              {...(!tablet && {
                history: {
                  label: "History",
                  listLabel: "Recent sends to this pane",
                  load: () => terminalHistory.entries(draftTarget),
                  onChoose: editDraft,
                },
              })}
              onStop={() => undefined}
              busy={false}
              ready={
                !sendDisabled &&
                operation === undefined &&
                (controlling || (preferredGrid !== undefined && control !== undefined))
              }
              sending={!sendDisabled && (operation === "send" || operation === "take")}
              sendingLabel={operation === "take" ? "Taking control" : "Sending"}
              sendLabel={
                unavailable
                  ? "Send, terminal unavailable"
                  : identityMismatch
                    ? "Send, remote machine identity changed"
                    : sendDisabled
                      ? "Send, unavailable until connection is restored"
                      : "Send"
              }
              stopLabel="Stop"
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              smartPunctuation={false}
              fadeColor={terminalColors.background}
              {...(!sendDisabled &&
                visible &&
                !readingText && {
                  leadingAction: <TerminalSystemPaste onStart={startPaste} />,
                })}
              {...(composerHeader !== undefined && { header: composerHeader })}
              {...(keyBar !== undefined && { footer: keyBar })}
            />
          </TerminalHistoryKeys>
        )}
      </View>
      {readingText && (
        <View
          style={[
            StyleSheet.absoluteFill,
            styles.textPanel,
            { backgroundColor: colors.surfaceCanvas },
          ]}
          accessibilityViewIsModal
        >
          <Button size="regular" variant="secondary" onPress={() => setScreenText(undefined)}>
            Back to terminal
          </Button>
          <Divider />
          <ScrollView contentContainerStyle={styles.textContent}>
            <Text selectable style={{ color: colors.fg }}>
              {screenText || "No text on screen."}
            </Text>
          </ScrollView>
        </View>
      )}
    </View>
  );
}

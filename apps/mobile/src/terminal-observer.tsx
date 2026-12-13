import { useConnectionNotice } from "@sigo/environment/headless";
import { markPhase } from "@sigo/relay/channel-client";
import { useStore } from "@sigo/state/react";
import {
  ImagePasteFailure,
  ReconnectInput,
  reconnectInputNotice,
  terminalImageNotice,
  terminalImagePasteResult,
} from "@sigo/terminals/client";
import {
  MAX_TERMINAL_INPUT_BYTES,
  TERMINAL_RECORDS_PATH,
  type ControlHolder,
  type TerminalGrid,
  type TerminalResumeCursor,
} from "@sigo/terminals/contract";
import { requireNativeView } from "expo";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type Ref,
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
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { GestureDetector, usePinchGesture } from "react-native-gesture-handler";
import { fromByteArray } from "react-native-quick-base64";

import { EnvironmentError } from "./environment-api.ts";
import {
  findMachineForCore,
  resolveTerminalConnectionIssue,
  type TerminalPaneStatus,
} from "./environment/connection-scope.ts";
import type { EnvironmentConnection } from "./environment/connection.ts";
import type { MobileEnvironmentProjectionState } from "./environment/environment-projection.ts";
import { AccessRefused, type AccessRefusal } from "./environment/join.ts";
import { DevRelayTiming } from "./environment/relay-timing.tsx";
import { usePageHeader } from "./page-header/page-header-slot.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { useElevations } from "./platform/theme/elevation.ts";
import { useTerminalPalette } from "./platform/theme/useTerminalPalette.ts";
import { useThemeColors } from "./platform/theme/useThemeColors.ts";
import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  terminalFontSizeStore,
  terminalKeyBarPagesStore,
} from "./storage/preferences-storage.ts";
import {
  InputRejected,
  openTerminalChannel,
  TakeRefused,
  type ChannelControl,
  type TerminalChannel,
} from "./terminal-channel.ts";
import {
  startTerminalClipboard,
  type TerminalClipboardOperation,
  type TerminalImagePaste,
} from "./terminal-clipboard-operation.ts";
import { TerminalConnectionBanner } from "./terminal-connection-banner.tsx";
import { insertClipboardText, type DraftSelection } from "./terminal-draft-selection.ts";
import { terminalDraftTargetFromLink, useTerminalDraft } from "./terminal-drafts.ts";
import { TerminalHistoryKeys } from "./terminal-history-keys.tsx";
import { terminalHistory, useTerminalHistoryRecall } from "./terminal-history.ts";
import { useKeyboardFitGrid } from "./terminal-keyboard-fit.ts";
import { legacyControlKeys } from "./terminal-keys.ts";
import type { TerminalLink, TerminalPlace } from "./terminal-link.ts";
import { encodeTerminalMessage } from "./terminal-message-encoder.ts";
import { meterClock, meterTerminal, type TerminalMeter } from "./terminal-metrics.ts";
import {
  decodeObserverFrame,
  decodeObserverGrid,
  projectObserverFrame,
  type ObserverFrame,
} from "./terminal-observer-frame.ts";
import { terminalObserverStyles as styles } from "./terminal-observer-styles.ts";
import { holderLabel, TerminalOtherInput } from "./terminal-other-input.tsx";
import { usePhoneInputWay } from "./terminal-phone-input-way.ts";
import { createTerminalReplay } from "./terminal-replay.ts";
import { TerminalSystemPaste } from "./terminal-system-paste.tsx";
import { TerminalToolsMenu, useTerminalTools } from "./terminal-tools-menu.tsx";
import { TerminalViewportScroll } from "./terminal-viewport-scroll.tsx";
import { viewportSize } from "./terminal-viewport.ts";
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

interface GridMetrics extends TerminalGrid {
  cellWidth: number;
  cellHeight: number;
  pixel: number;
}

interface TerminalSurface {
  write(data: string): Promise<string | null | void>;
  viewportText(): Promise<string>;
  readObserverSnapshot?(): Promise<string | null>;
  focusObservedInput?(): Promise<boolean>;
}

const nativeResizeTimeoutMs = 5000;

async function waitForObserverGrid(
  surface: TerminalSurface,
  grid: TerminalGrid,
  signal: AbortSignal,
) {
  if (!surface.readObserverSnapshot || signal.aborted) return;
  await new Promise<void>((resolve, reject) => {
    let retry: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    let mismatched = false;
    const timeout = setTimeout(
      () => finish(new Error("Device cannot display the current terminal size.")),
      nativeResizeTimeoutMs,
    );
    const abort = () => finish(new Error("Terminal attachment canceled."));
    function finish(error?: Error) {
      finished = true;
      clearTimeout(timeout);
      clearTimeout(retry);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    }
    async function check() {
      let raw: string | null = null;
      try {
        raw = (await surface.readObserverSnapshot?.()) ?? null;
      } catch {
        // Older native views can reject an unsupported snapshot call.
      }
      if (finished) return;
      const current = decodeObserverGrid(raw ?? null);
      if (current) mismatched = !fitsGrid(current, grid);
      if (!mismatched) finish();
      else retry = setTimeout(() => void check(), 16);
    }
    signal.addEventListener("abort", abort, { once: true });
    void check();
  });
}

async function readObserverFrame(surface: TerminalSurface, grid: TerminalGrid | undefined) {
  try {
    const raw = await surface.readObserverSnapshot?.();
    const frame = decodeObserverFrame(raw ?? null);
    return frame && fitsGrid(grid, frame) ? frame : undefined;
  } catch {
    // The native surface is still usable if projection is unsupported or the capture fails.
    return undefined;
  }
}

/** In-flight operation: taking control, resizing, or sending. */
type Operation = "take" | "resize" | "send";

/** A message box draft on its way to the terminal; `enter: false` is `Insert without Enter` (decision 0129 section 3). */
interface DraftSubmission {
  readonly text: string;
  readonly enter: boolean;
}

/** Outbound data-channel write: terminal bytes or resize while holding input control. */
type ChannelCommand =
  | { kind: "data"; bytes: Uint8Array | readonly Uint8Array[] }
  | ({ kind: "resize" } & TerminalGrid);

interface Viewer {
  attemptId: number;
  signal: AbortSignal;
  streamId?: string;
  firstFrameReceived: boolean;
  cancelClipboard?: () => void;
  /** Data channel for this terminal view (ADR-0028), populated once open. */
  channel?: TerminalChannel;
  control?: ChannelControl;
  /** Epoch from this view's take-control ack; attached to writes and must match control state to hold input control. */
  heldEpoch?: number;
  targetGrid?: TerminalGrid;
  preferredGrid?: TerminalGrid;
  pending?: Operation;
  /** Draft queued to send once take-control succeeds. */
  resend?: DraftSubmission;
  /** Unsent bytes typed directly on a hardware keyboard into the terminal (coalesced in order, one request at a time). */
  keys?: number[];
  /** Whether this device recently held input control; not cleared by an intermediate "unowned" state when another device takes control. */
  inputHeld?: boolean;
  /** First-frame and send latency telemetry in dev builds. */
  meter?: TerminalMeter;
  /** Timestamp of the latest "Send" tap (measured from tap, including implicit take-control). */
  draftAt?: number;
}

class MobileTerminalResume {
  readonly href: string;
  readonly queue: ReconnectInput;
  #cursor: TerminalResumeCursor | undefined;
  #usable = false;
  #uncertain = false;

  constructor(href: string, queue: ReconnectInput) {
    this.href = href;
    this.queue = queue;
  }

  get cursor() {
    return this.#usable ? this.#cursor : undefined;
  }

  get uncertain() {
    return this.#uncertain;
  }

  updateCursor(cursor: TerminalResumeCursor | undefined, snapshot = false) {
    this.#cursor = cursor;
    this.#usable = !snapshot;
  }

  confirmSnapshot() {
    this.#usable = true;
  }

  advance(bytes: number) {
    if (this.#cursor) this.#cursor.offset += bytes;
  }

  setUncertain(uncertain: boolean) {
    this.#uncertain = uncertain;
  }
}

function writable(viewer: Viewer) {
  return (
    !viewer.signal.aborted &&
    viewer.firstFrameReceived &&
    viewer.control?.owner === "self" &&
    viewer.control.epoch === viewer.heldEpoch
  );
}

/** Whether two control events refer to the same holder. */
function sameHolder(left: ControlHolder | undefined, right: ControlHolder | undefined) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

const NativeTerminal = requireNativeView<{
  readOnly: boolean;
  allowTerminalReplies: boolean;
  style: StyleProp<ViewStyle>;
  theme: {
    background: string;
    foreground: string;
    cursorColor: string;
    palette?: readonly string[];
  };
  ref: Ref<TerminalSurface>;
  onResize: (event: { nativeEvent: GridMetrics }) => void;
  onTextSelection: (event: { nativeEvent: { text: string } }) => void;
  onInput: (event: { nativeEvent: { data: string } }) => void;
  /** Screen and input modes from the native parser: once after the first write, then on every change. */
  onTerminalModes: (event: { nativeEvent: unknown }) => void;
}>("ExpoLibghostty");

const initialViewport = { width: 160, height: 96 };

function fitsGrid(current: TerminalGrid | undefined, grid: TerminalGrid) {
  return current?.cols === grid.cols && current.rows === grid.rows;
}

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
  const terminalColors = useTerminalPalette();
  const [previewFontSize, setPreviewFontSize] = useState<number>();
  const pinch = useRef<{ start: number; current: number }>(undefined);
  const [observerFrame, setObserverFrame] = useState<ObserverFrame>();
  const [status, setStatus] = useState<TerminalPaneStatus>("connecting");
  const [autoReconnect, setAutoReconnect] = useState(0);
  const [control, setControl] = useState<{
    owner: ChannelControl["owner"];
    holder?: ControlHolder | undefined;
    writable: boolean;
  }>();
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
  const attaching = status === "connecting" || status === "reconnecting";
  const failed = !attaching && status !== "observing";
  const reconnectingWithFrame = status === "reconnecting" && lastFrameAt !== undefined;
  const machineStatus = findMachineForCore(environmentState?.projection, link.reference.coreId);
  const connectionIssue = resolveTerminalConnectionIssue({
    transport: environmentState?.transport,
    localCore: environmentState?.projection?.localCore,
    machine: machineStatus,
    paneStatus: status,
  });
  const upstreamBlocked =
    connectionIssue !== undefined &&
    (connectionIssue.scope === "machine_target" || connectionIssue.scope === "local_core");
  const identityMismatch = Boolean(connectionIssue?.identityMismatch);
  const connectionInterrupted =
    status === "reconnecting" ||
    status === "disconnected" ||
    Boolean(connectionIssue?.blocking) ||
    environmentState?.transport === "relay_disconnected" ||
    environmentState?.transport === "reconnecting";
  const connectionNotice = useConnectionNotice(
    connectionInterrupted,
    status === "unavailable" ||
      status === "failed" ||
      identityMismatch ||
      environmentState?.projection?.localCore.lastErrorCode === "identity_changed",
  );
  const inputBlocked =
    status !== "observing" || connectionProbe || Boolean(connectionIssue?.blocking);
  const keysDuringReconnect =
    active &&
    visible &&
    lastFrameAt !== undefined &&
    !identityMismatch &&
    (status === "disconnected" || status === "reconnecting");

  // A terminal stream can close while the computer's directory connection stays healthy.
  useEffect(() => {
    if (!active || !visible || status !== "disconnected" || upstreamBlocked || connectionProbe)
      return;
    const timer = setTimeout(() => setAutoReconnect((current) => current + 1), 1_000);
    return () => clearTimeout(timer);
  }, [active, visible, status, upstreamBlocked, connectionProbe]);

  const [screenText, setScreenText] = useState<string>();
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

  // Keep the last frame after disconnect/unavailable: do not force-close an open screen-text panel and keep menu read available (SIGO-202 A6).
  const readingText = screenText !== undefined;
  const viewing = status === "observing" && !inputBlocked && !readingText;
  const reportViewing = useEffectEvent((value: boolean) => onViewing?.(value));
  useEffect(() => {
    reportViewing(viewing);
    return () => reportViewing(false);
  }, [viewing]);
  const canRead = status === "observing" || lastFrameAt !== undefined;
  const controlling = status === "observing" && !inputBlocked && control?.writable;
  const flowColumns = preferredGrid?.cols;
  const flow =
    observerFrame && flowColumns ? projectObserverFrame(observerFrame, flowColumns) : undefined;
  const displayedFlow = controlling || scrollHistory ? undefined : flow;
  const colors = useThemeColors();
  const terminalElevation = useElevations();

  // Match the measured native pitch to JetBrains Mono's 0.6em advance.
  const baseFontPoints = observedGrid ? Math.round(observedGrid.cellWidth / 0.6) : undefined;
  const fontScale =
    baseFontPoints === undefined ? 1 : (previewFontSize ?? fontSize) / baseFontPoints;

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

  function syncControl(connection: Viewer) {
    if (connection.control)
      setControl({
        owner: connection.control.owner,
        holder: connection.control.holder,
        writable: writable(connection),
      });
  }

  function receiveControl(connection: Viewer, event: ChannelControl) {
    // Ignore late control events from a superseded or aborted observing attempt (SIGO-257).
    if (viewer.current !== connection || connection.signal.aborted) return;
    const previous = connection.control;
    const hadInput =
      connection.inputHeld === true ||
      previous?.owner === "self" ||
      connection.heldEpoch !== undefined;
    const changed =
      event.owner === "other" &&
      previous !== undefined &&
      (previous.owner !== "other" ||
        previous.epoch !== event.epoch ||
        !sameHolder(previous.holder, event.holder));
    connection.control = event;
    clipboard.current?.controlChanged(event);
    if (__DEV__ && event.owner === "self" && previous?.owner !== "self" && environment.access)
      markPhase(environment.access.scope.environmentId, "terminal-control");
    if (event.owner === "self") connection.inputHeld = true;
    if (changed) {
      setOtherInput({ holder: event.holder });
      if (hadInput) {
        // Another device typed: invalidate stale send intent, keep draft in the composer, and switch back to this device on next send.
        delete connection.resend;
        setLost({ holder: event.holder });
        setOperationError("");
      }
      connection.inputHeld = false;
    } else if (event.owner !== "other") {
      setOtherInput(undefined);
      setLost(undefined);
    }
    if (event.owner !== "self") {
      delete connection.heldEpoch;
      delete connection.targetGrid;
    }
    syncControl(connection);
    if (connection.firstFrameReceived && !inputBlocked) {
      continueReply(connection);
    }
  }

  /** Send the pending draft if any; implicitly take control first if needed. Only one pending draft is kept; newer drafts overwrite older ones. */
  function continueReply(connection: Viewer) {
    const reply = connection.resend;
    if (
      reply === undefined ||
      connection.pending ||
      connection.signal.aborted ||
      !connection.firstFrameReceived ||
      inputBlocked
    )
      return;
    if (!writable(connection)) {
      void takeControl().then((taken) => {
        if (taken) {
          // Flush keys pressed during take-control before sending the queued draft.
          continueKeys(connection);
          continueReply(connection);
        } else {
          abandonQueuedInput(connection);
        }
      });
      return;
    }
    delete connection.resend;
    setLost(undefined);
    setOtherInput(undefined);
    sendText(reply);
  }

  /**
   * Single exit when implicit take-control fails: discard undelivered keys and queued draft so they never
   * replay on a future control event (SIGO-202 A2). Let the user inspect the screen and re-enter input.
   */
  function abandonQueuedInput(connection: Viewer) {
    delete connection.keys;
    delete connection.resend;
  }

  /** Send draft: only triggered manually while observing with a fresh first frame; never sends or auto-replays during disconnect, reconnect, or upstream faults. */
  function sendDraft(enter = true) {
    const connection = viewer.current;
    if (
      inputBlocked ||
      !connection ||
      !connection.firstFrameReceived ||
      (!draft && (tablet || !enter)) ||
      connection.signal.aborted
    )
      return;
    setLost(undefined);
    setOtherInput(undefined);
    setDraftRetry(undefined);
    clipboard.current?.cancel();
    connection.resend = { text: draft, enter };
    connection.draftAt = meterClock();
    continueReply(connection);
  }

  /** Implicit take-control: combines take-control and RESIZE into one record and awaits ack (reconciled by takeId); keys and draft pressed before ack queue locally. */
  async function takeControl(showOperation = true): Promise<boolean> {
    const connection = viewer.current;
    if (
      !connection ||
      connection.signal.aborted ||
      !connection.firstFrameReceived ||
      inputBlocked ||
      writable(connection) ||
      connection.pending
    )
      return false;
    if (!connection.control || !connection.channel) {
      setOperationError("Terminal is not connected yet. Please try again shortly.");
      return false;
    }
    if (!ptyGrid) {
      setOperationError("Terminal view is not ready yet. Please try again shortly.");
      return false;
    }

    connection.pending = "take";
    if (showOperation) setOperation("take");
    setOperationError("");
    try {
      const control = await connection.channel.take(ptyGrid);
      if (viewer.current !== connection || connection.signal.aborted) return false;
      connection.control = control;
      connection.heldEpoch = control.epoch;
      connection.targetGrid = ptyGrid;
      connection.inputHeld = true;
      syncControl(connection);
      return true;
    } catch (error) {
      if (viewer.current !== connection || connection.signal.aborted) return false;
      setOperationError(
        error instanceof TakeRefused && error.result === "conflict"
          ? "Another device just took control. Please send again."
          : "Could not take control. Please try again.",
      );
      return false;
    } finally {
      delete connection.pending;
      if (viewer.current === connection && !connection.signal.aborted && showOperation)
        setOperation(undefined);
    }
  }

  async function runCommand(
    command: ChannelCommand,
    submitted?: DraftSubmission,
    fromKeys = false,
  ) {
    const submittedDraft = submitted?.text;
    const connection = viewer.current;
    const channel = connection?.channel;
    const epoch = connection?.heldEpoch;
    if (
      !connection ||
      !channel ||
      epoch === undefined ||
      !connection.firstFrameReceived ||
      inputBlocked ||
      !writable(connection) ||
      connection.pending
    )
      return;

    const startedAt = meterClock();
    connection.pending = command.kind === "data" ? "send" : "resize";
    if (!fromKeys) setOperation(connection.pending);
    if (submittedDraft !== undefined) {
      setOperationError("");
      setReplyUnconfirmed(true);
    }
    try {
      // Wait for Host daemon input ack (SIGO-300): only confirmed once written to the terminal; rejected writes (e.g. stale epoch) wrote zero bytes and hit InputRejected below.
      if (command.kind === "data") await channel.input(epoch, command.bytes);
      else await channel.resize(epoch, command);
      if (viewer.current !== connection || connection.signal.aborted) return;
      if (command.kind === "data")
        connection.meter?.sent(
          submittedDraft === undefined ? startedAt : (connection.draftAt ?? startedAt),
        );
      if (submittedDraft !== undefined) {
        setReplyUnconfirmed(false);
        setDraft((current) => (current === submittedDraft ? "" : current));
        if (submittedDraft !== "") terminalHistory.record(draftTarget, submittedDraft);
        // Insert without Enter (decision 0129 section 3): finish the line in the terminal's own line editor.
        if (!submitted?.enter) enterDirectTyping();
      }
      if (command.kind === "resize") connection.targetGrid = command;
    } catch (error) {
      if (viewer.current !== connection || connection.signal.aborted) return;
      delete connection.heldEpoch;
      syncControl(connection);
      // outcome_unknown (SIGO-260): bytes may already have reached the terminal; fall through to the unknown-outcome path instead of treating as unsent.
      if (error instanceof InputRejected && error.reason !== "outcome_unknown") {
        // Guaranteed not written to the terminal: keep the draft (restore if cleared), mark "Unsent" with Retry, and drop queued keys for manual retry.
        if (submitted !== undefined) {
          setReplyUnconfirmed(false);
          setDraft((current) => current || submitted.text);
          setDraftRetry({ submission: submitted, outcome: "rejected" });
        } else if (fromKeys) {
          delete connection.keys;
          delete connection.resend;
          setOperationError(
            "Key input was not delivered: control moved to another device. Check the terminal before trying again.",
          );
        }
        return;
      }
      // Channel disconnected: bytes may or may not have arrived; keep draft unconfirmed and never auto-replay.
      // An unconfirmed insert keeps its own Retry, so retrying it still sends no Enter.
      if (submitted && !submitted.enter)
        setDraftRetry({ submission: submitted, outcome: "unknown" });
      if (fromKeys) {
        const retained = resumeState.current;
        if (retained?.href === link.href) {
          retained.setUncertain(true);
          retained.queue.reject();
        }
        delete connection.keys;
        delete connection.resend;
        setOperationError(
          "Key input may not have been delivered. Check the terminal before trying again.",
        );
      } else {
        setOperationError(
          command.kind === "resize" ? "Could not confirm terminal size. Type again to retry." : "",
        );
      }
    } finally {
      delete connection.pending;
      if (viewer.current === connection && !connection.signal.aborted) {
        if (!fromKeys) setOperation(undefined);
        // Continue sending keys pressed mid-flight (taking control first if needed), then flush any queued draft.
        continueKeys(connection);
        continueReply(connection);
      }
    }
  }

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

  function queueReconnectInput(bytes: readonly number[]) {
    if (!inputBlocked) return false;
    const retained = resumeState.current;
    if (
      retained?.href === link.href &&
      retained.cursor &&
      active &&
      visible &&
      !identityMismatch &&
      !readingText &&
      AppState.currentState === "active"
    ) {
      if (retained.uncertain)
        setOperationError(
          "Key input may not have been delivered. Check the terminal before trying again.",
        );
      else retained.queue.push(Uint8Array.from(bytes));
    }
    return true;
  }

  /** Key bytes from the native terminal view: queue and send in order; the first key implicitly takes control and waits for ack. */
  function sendKeys(base64: string) {
    const connection = viewer.current;
    if (!(keyboardInput || directTyping)) return;
    const bytes = legacyControlKeys(Array.from(atob(base64), (char) => char.charCodeAt(0)));
    if (queueReconnectInput(bytes) || !connection?.firstFrameReceived) return;
    enqueueKeys(connection, bytes);
  }

  /** Bytes from the expandable key bar: enqueue only while actively viewing in foreground with first frame ready; drop immediately when disconnected, backgrounded, or failed. */
  function sendPanelKeys(bytes: readonly number[]) {
    const connection = viewer.current;
    if (
      queueReconnectInput(bytes) ||
      !connection?.firstFrameReceived ||
      AppState.currentState !== "active"
    )
      return;
    enqueueKeys(connection, bytes);
  }

  function enqueueKeys(connection: Viewer, bytes: readonly number[]) {
    if (
      !bytes.length ||
      connection.signal.aborted ||
      !connection.firstFrameReceived ||
      inputBlocked
    )
      return;
    clipboard.current?.cancel();
    const queued = [...(connection.keys ?? []), ...bytes];
    // Per-request byte cap so holding down a key cannot buffer unboundedly.
    connection.keys = queued.slice(0, MAX_TERMINAL_INPUT_BYTES);
    setLost(undefined);
    setOtherInput(undefined);
    continueKeys(connection);
  }

  /** Flush queued keys in order if holding control, or take control first then flush; discard the queue on failure without auto-replay. */
  function continueKeys(connection: Viewer) {
    if (!connection.keys?.length || connection.pending) return;
    if (connection.signal.aborted || !connection.firstFrameReceived || inputBlocked) {
      delete connection.keys;
      return;
    }
    if (writable(connection)) {
      flushKeys(connection);
      return;
    }
    void takeControl(false).then((taken) => {
      if (taken) flushKeys(connection);
      else abandonQueuedInput(connection);
    });
  }

  const continueDirectInput = useEffectEvent(continueKeys);

  function flushKeys(connection: Viewer) {
    const keys = connection.keys;
    if (!keys?.length || connection.pending || !writable(connection)) return;
    if (connection.signal.aborted) {
      delete connection.keys;
      return;
    }
    const batch = keys.slice(0, MAX_TERMINAL_INPUT_BYTES);
    connection.keys = keys.slice(batch.length);
    void runCommand({ kind: "data", bytes: Uint8Array.from(batch) }, undefined, true);
  }

  /**
   * Send a message box draft as one unit: one bracketed paste when the program enabled it, then Enter unless the
   * user chose `Insert without Enter` (decision 0129 section 3).
   */
  function sendText({ text, enter }: DraftSubmission) {
    const chunks = encodeTerminalMessage(text, {
      bracketedPaste: latestModes.current.bracketedPaste,
      enter,
    });
    // An empty message box sends Enter alone, so a choice can be confirmed without the keyboard (SIGO-717).
    if (!chunks.length && (text !== "" || !enter)) return;
    void runCommand(
      { kind: "data", bytes: chunks.length ? chunks : [Uint8Array.of(0x0d)] },
      { text, enter },
    );
  }

  useEffect(() => {
    if (!readingText) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      setScreenText(undefined);
      return true;
    });
    return () => back.remove();
  }, [readingText]);

  useEffect(() => {
    if (!ready || !active || environmentState?.phase === "refused" || identityMismatch) {
      if (viewer.current) {
        delete viewer.current.keys;
        delete viewer.current.resend;
      }
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const attemptId = ++attemptSeq.current;
    const prior = resumeState.current;
    if (prior && prior.href !== link.href) prior.queue.reset();
    const retained =
      prior?.href === link.href
        ? prior
        : new MobileTerminalResume(
            link.href,
            new ReconnectInput((reason) => setOperationError(reconnectInputNotice[reason])),
          );
    resumeState.current = retained;
    const connection: Viewer = { attemptId, signal, firstFrameReceived: false };
    initializeConnectionGrid(connection);
    viewer.current = connection;
    const appState = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        // Unfocused / backgrounded: stop sending and drop unsent keys instead of buffering until foreground return.
        delete connection.keys;
        delete connection.resend;
        retained.queue.reject();
        controller.abort();
      }
    });

    async function resize(grid: TerminalGrid) {
      const current = metrics.current;
      if (!current) throw new Error("Terminal view is not ready yet.");
      if (fitsGrid(current, grid)) return;
      const size = viewportSize(grid, current);
      await new Promise<void>((resolve, reject) => {
        if (signal.aborted) throw new Error("Terminal attachment canceled.");
        const done = (error?: Error) => {
          clearTimeout(timeout);
          signal.removeEventListener("abort", abort);
          waiting.current = undefined;
          if (error) reject(error);
          else resolve();
        };
        const abort = () => done(new Error("Terminal attachment canceled."));
        const timeout = setTimeout(
          () => done(new Error("Device cannot display the current terminal size.")),
          nativeResizeTimeoutMs,
        );
        signal.addEventListener("abort", abort, { once: true });
        waiting.current = (next) => {
          if (fitsGrid(next, grid)) done();
        };
        setViewport(size);
      });
    }

    async function connect() {
      setStatus(attemptId === 1 ? "connecting" : "reconnecting");
      setConnectionProbe(false);
      setControl(undefined);
      setOperation(undefined);
      const meter = meterTerminal(TERMINAL_RECORDS_PATH);
      connection.meter = meter;
      signal.addEventListener("abort", () => meter.stop(), { once: true });
      try {
        const opened = currentVisible();
        const cursor = retained.cursor;
        const channel = await openTerminalChannel(
          environment,
          currentReference(),
          opened,
          signal,
          cursor,
        );
        if (signal.aborted) return;
        connection.channel = channel;
        if (currentVisible() !== opened) channel.setVisible(!opened);
        const replay = createTerminalReplay();
        let snapshot = true;
        let snapshotBytes = 0;
        let resumeConfirmed = false;
        let resumeWrite = false;
        const resumeKeys = (grid: TerminalGrid) => {
          if (!resumeConfirmed || resumeWrite) return;
          resumeWrite = true;
          if (!retained.queue.pending) return;
          if (retained.uncertain || connection.control?.owner !== "none" || !currentVisible()) {
            retained.queue.reject();
            return;
          }
          // Receipts must be consumed by the event loop while this write waits for a guarded take.
          connection.pending = "send";
          void channel
            .take(grid, true)
            .then(async (taken) => {
              if (signal.aborted || !currentVisible() || taken.owner !== "self") {
                retained.queue.reject();
                return;
              }
              connection.heldEpoch = taken.epoch;
              syncControl(connection);
              const bytes = retained.queue.drain();
              if (bytes.length) await channel.input(taken.epoch, bytes);
            })
            .catch((error: unknown) => {
              retained.queue.reject();
              if (
                error instanceof TakeRefused ||
                (error instanceof InputRejected && error.reason !== "outcome_unknown")
              ) {
                setOperationError(reconnectInputNotice.changed);
              } else {
                retained.setUncertain(true);
                setOperationError(
                  "Key input may not have been delivered. Check the terminal before trying again.",
                );
              }
            })
            .finally(() => {
              delete connection.pending;
              if (viewer.current === connection && !signal.aborted) continueDirectInput(connection);
            });
        };
        let sourceGrid: TerminalGrid | undefined;
        let parserGrid: TerminalGrid | undefined;
        let resetParser = attemptId !== 1;
        for await (const event of channel.events) {
          if (signal.aborted) return;
          if (event.kind === "resume_started") {
            retained.updateCursor({ id: event.id, offset: event.offset }, event.snapshot);
            resumeConfirmed = !event.snapshot;
            snapshot = event.snapshot;
            if (snapshot) {
              retained.queue.reject();
            } else resetParser = false;
          } else if (event.kind === "control") {
            controlChanged(connection, event);
          } else if (event.kind === "resize") {
            sourceGrid = event;
            if (!fitsGrid(parserGrid, event)) parserGrid = undefined;
            if (!resetParser) {
              await resize(event);
              if (signal.aborted) return;
              if (connection.firstFrameReceived) setObservedGrid(metrics.current);
              if (resumeConfirmed && !connection.firstFrameReceived) {
                connection.firstFrameReceived = true;
                resumeKeys({ cols: event.cols, rows: event.rows });
                retained.setUncertain(false);
                setStatus("observing");
              }
            }
          } else if (event.kind === "data") {
            if (!sourceGrid) throw new Error("Environment has not sent terminal size yet.");
            if (event.data.length === 0) continue;
            snapshotBytes += event.data.length;
            const decoded = atob(fromByteArray(event.data));
            let data = snapshot ? replay.receive(decoded) : decoded;
            if (data === undefined) continue;
            const surface = terminal.current;
            if (!surface) return;
            if (resetParser) await resize(sourceGrid);
            if (!fitsGrid(parserGrid, sourceGrid)) {
              // The view can report its new size before Ghostty resizes the parser.
              await waitForObserverGrid(surface, sourceGrid, signal);
              if (signal.aborted || viewer.current !== connection) return;
              parserGrid = sourceGrid;
            }
            if (resetParser) {
              // Replace the parser's scrollback with the fresh core replay.
              data = "\x1bc" + data;
              resetParser = false;
            }
            // Preserve byte order and cap each bridge write at 48 KiB.
            for (let offset = 0; offset < data.length; offset += 49152) {
              if (signal.aborted || viewer.current !== connection) return;
              const chunk = data.slice(offset, offset + 49152);
              try {
                await surface.write(btoa(chunk));
              } catch (error) {
                retained.updateCursor(undefined);
                throw error;
              }
              if (!snapshot) retained.advance(chunk.length);
            }
            if (snapshot) {
              retained.advance(snapshotBytes);
              retained.confirmSnapshot();
              retained.setUncertain(false);
            }
            snapshotBytes = 0;
            const frame = writable(connection)
              ? undefined
              : await readObserverFrame(surface, sourceGrid);
            meter.output();
            if (signal.aborted || viewer.current !== connection) return;
            if (frame?.layout === "pending") continue;
            setObserverFrame(frame);
            setObservedGrid(metrics.current);
            const isFirstFrame = !connection.firstFrameReceived;
            connection.firstFrameReceived = true;
            lastFrameAtRef.current = Date.now();
            if (isFirstFrame) {
              setLastFrameAt(lastFrameAtRef.current);
              if (__DEV__ && environment.access)
                markPhase(environment.access.scope.environmentId, "terminal-first-frame");
            }
            if (unavailableTries.current > 0) {
              unavailableTries.current = 0;
              setRetryExhausted(false);
            }
            setStatus("observing");
          }
        }
        if (signal.aborted || viewer.current !== connection) return;
        connection.cancelClipboard?.();
        if (connection.keys?.length) setOperationError(reconnectInputNotice.changed);
        if (connection.pending === "send") retained.setUncertain(true);
        delete connection.keys;
        delete connection.resend;
        setControl(undefined);
        setOperation(undefined);
        setLastFrameAt(lastFrameAtRef.current);
        setStatus("disconnected");
        // Host daemon closes the stream cleanly on revocation without a 401; re-probe join with credentials and route to the refusal screen only on actual denial.
        setConnectionProbe(true);
        try {
          await environment.join(AbortSignal.any([signal, AbortSignal.timeout(4_000)]));
        } catch (cause) {
          if (signal.aborted || viewer.current !== connection) return;
          if (cause instanceof EnvironmentError && cause.status === 401) {
            accessRequired();
            return;
          }
          if (cause instanceof AccessRefused) {
            accessRequired(cause.reason);
            return;
          }
          // Network failures remain disconnects; keep the disconnected state.
        } finally {
          if (!signal.aborted && viewer.current === connection) setConnectionProbe(false);
        }
      } catch (cause) {
        if (signal.aborted || viewer.current !== connection) return;
        connection.cancelClipboard?.();
        if (connection.keys?.length) setOperationError(reconnectInputNotice.changed);
        if (connection.pending === "send") retained.setUncertain(true);
        delete connection.keys;
        delete connection.resend;
        setControl(undefined);
        setOperation(undefined);
        setLastFrameAt(lastFrameAtRef.current);
        if (cause instanceof EnvironmentError && cause.status === 401) {
          accessRequired();
          return;
        }
        if (cause instanceof AccessRefused) {
          accessRequired(cause.reason);
          return;
        }
        // 404 means the terminal is gone; network/Relay errors with a prior frame count as disconnected, using "failed" only when initial connect fails.
        if (cause instanceof EnvironmentError && cause.status === 404) {
          retained.queue.reject();
          retained.updateCursor(undefined);
          unavailableTries.current += 1;
          setRetryExhausted(unavailableTries.current > 1);
        }
        setStatus(
          cause instanceof EnvironmentError && cause.status === 404
            ? "unavailable"
            : lastFrameAtRef.current !== undefined
              ? "disconnected"
              : "failed",
        );
      } finally {
        controller.abort();
      }
    }

    void connect();
    return () => {
      controller.abort();
      appState.remove();
      if (connection.pending === "send") retained.setUncertain(true);
      if (viewer.current === connection) viewer.current = undefined;
    };
  }, [
    active,
    autoReconnect,
    environment,
    environmentState?.phase,
    identityMismatch,
    link.href,
    ready,
    reconnectToken,
  ]);

  useEffect(() => () => resumeState.current?.queue.reset(), []);
  useEffect(() => {
    if (!active || !visible || identityMismatch) resumeState.current?.queue.reject();
  }, [active, visible, identityMismatch]);

  function startPaste() {
    const connection = viewer.current;
    if (
      !visible ||
      readingText ||
      status !== "observing" ||
      !connection?.control ||
      connection.signal.aborted ||
      AppState.currentState !== "active"
    )
      return;
    clipboard.current?.cancel();
    setPasteNotice("");
    const revision = draftRevision.current;
    const selection = draftSelection.current;
    const channel = connection.channel;
    /** Paste image over a data-channel image record: implicitly take control first if needed and attach the ack epoch. */
    const pasteImage: TerminalImagePaste = async (image, pasteSignal, onCommit) => {
      if (!writable(connection) && !(await takeControl(false)))
        throw new ImagePasteFailure(terminalImageNotice.changed);
      pasteSignal.throwIfAborted();
      const epoch = connection.heldEpoch;
      if (!channel || epoch === undefined || !writable(connection))
        throw new ImagePasteFailure(terminalImageNotice.changed);
      onCommit();
      try {
        const result = await channel.pasteImage(
          epoch,
          { ...image, bracketed: latestModes.current.bracketedPaste },
          pasteSignal,
        );
        return terminalImagePasteResult(result);
      } catch (error) {
        if (!(error instanceof InputRejected)) throw error;
        // Chunk rejected (control moved elsewhere): drop held epoch just like InputRejected so the next paste or send re-takes control.
        delete connection.heldEpoch;
        syncControl(connection);
        return "unsent";
      }
    };
    const paste = startTerminalClipboard({
      lifetime: connection.signal,
      control: connection.control,
      paste: channel && pasteImage,
      ready: () =>
        connection.preferredGrid !== undefined &&
        connection.pending !== "take" &&
        connection.pending !== "send",
      ownsFeedback: () => isCurrentPaste(paste),
      report: setPasteNotice,
      onText(text) {
        // Keep the user's edits if the draft changed while the system clipboard provider was reading.
        if (draftRevision.current !== revision) return;
        const inserted = insertClipboardText(draft, selection, text);
        draftRevision.current += 1;
        draftSelection.current = inserted.selection;
        setDraft(inserted.value);
        setPasteSelection(inserted.selection);
      },
    });
    clipboard.current = paste;
    rememberPaste(paste);
    connection.cancelClipboard = () => paste.cancel();
    return paste;
  }

  async function readScreen() {
    clipboard.current?.cancel();
    if (flowView.current) {
      setScreenText(flowView.current.readText());
      return;
    }
    try {
      const screen = await terminal.current?.viewportText();
      if (screen !== undefined) setScreenText(screen);
    } catch {
      setScreenText("Could not read screen text right now.");
    }
  }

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
      {__DEV__ && environment.access && (
        <DevRelayTiming environmentId={environment.access.scope.environmentId} />
      )}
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

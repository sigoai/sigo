// Connection state of a terminal observation pane (terminal-observer.tsx) for its two ownership modes (ADR-0049):
// - self-owned (Peek, standalone terminals): React state written by use-terminal-connection;
// - runtime-owned (workbench layout panes): the WorkbenchTerminalSession store, which outlives the card while its Tab is hidden.
// Both modes are exposed through one `ObserverState`, so the pane reads and writes connection state without knowing who owns it.
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import type { TerminalGrid } from "@sigo/terminals/contract";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";

import { useEnvironmentRenewing } from "../environment/use-environment.ts";
import {
  initialSessionView,
  resolveUpdate,
  type TerminalSessionView,
  type WorkbenchTerminalSession,
} from "./terminal-runtime/workbench-terminal-session.ts";
import type {
  TakeoverNotice,
  TerminalObserverProps,
  ViewerConnection,
  ViewStatus,
} from "./terminal-session-types.ts";

/** Layout pane runtime binding (`session` is undefined until the runtime opens it). */
export type ObserverRuntime = TerminalObserverProps["runtime"];

/** Stand-in state while a runtime-owned pane waits for its session (stage or terminal state not ready yet). */
const PENDING_SESSION = createStore<TerminalSessionView>(() => initialSessionView(false));
const PENDING_RECOVERY_SESSION = createStore<TerminalSessionView>(() => initialSessionView(true));

/** Setters of the self-owned state, handed to use-terminal-connection. */
export interface OwnConnectionState {
  readonly connection: RefObject<ViewerConnection | null>;
  readonly setStatus: (status: ViewStatus) => void;
  readonly setGrid: (grid: TerminalGrid | undefined) => void;
  readonly setError: Dispatch<SetStateAction<string>>;
  readonly setNotice: Dispatch<SetStateAction<TakeoverNotice | undefined>>;
  readonly setRecoveryGated: (gated: boolean) => void;
}

export interface ObserverState {
  readonly view: TerminalSessionView;
  readonly connection: RefObject<ViewerConnection | null>;
  readonly setStatus: (next: ViewStatus) => void;
  readonly setOperationError: (update: SetStateAction<string>) => void;
  readonly setNotice: (update: SetStateAction<TakeoverNotice | undefined>) => void;
  /** Self-owned state (unused while runtime-owned: those panes never open their own connection). */
  readonly own: OwnConnectionState;
}

function useOwnConnectionState(initialRecovery: boolean): {
  view: TerminalSessionView;
  own: OwnConnectionState;
} {
  const connection = useRef<ViewerConnection | null>(null);
  const [status, setStatus] = useState<ViewStatus>("connecting");
  const [recoveryGated, setRecoveryGated] = useState(initialRecovery);
  // Actual core cols/rows: from terminal stream resize events, never estimated from local canvas.
  const [grid, setGrid] = useState<TerminalGrid>();
  const [error, setError] = useState("");
  // Another device just typed: header shows "<device> just typed", and a takeover banner appears if this device previously held control.
  const [notice, setNotice] = useState<TakeoverNotice>();
  return {
    view: { status, grid, error, notice, recoveryGated },
    own: { connection, setStatus, setGrid, setError, setNotice, setRecoveryGated },
  };
}

/** Connection state for the pane's ownership mode: runtime-owned panes read and write their session's store. */
export function useObserverState(runtime: ObserverRuntime, initialRecovery = false): ObserverState {
  const { view: ownView, own } = useOwnConnectionState(initialRecovery);
  const session = runtime?.session;
  const pending = initialRecovery ? PENDING_RECOVERY_SESSION : PENDING_SESSION;
  const shared = useStore(session?.state ?? pending, (view) => view);
  return {
    view: runtime ? shared : ownView,
    connection: session?.connection ?? own.connection,
    setStatus: (next) => {
      if (session) session.state.setState({ status: next });
      else own.setStatus(next);
    },
    setOperationError: (update) => {
      if (session)
        session.state.setState({ error: resolveUpdate(update, session.state.getState().error) });
      else own.setError(update);
    },
    setNotice: (update) => {
      if (session)
        session.state.setState({ notice: resolveUpdate(update, session.state.getState().notice) });
      else own.setNotice(update);
    },
    own,
  };
}

/**
 * Reconnect requests: runtime-owned panes restart their session, self-owned panes bump `attempt` to reopen their connection.
 * While the Environment is renewing (reconnecting via Relay after stream drop), "reconnect terminal" is queued until renewal finishes:
 * otherwise the attempt still carries the expired session and is guaranteed to fail on the first try (SIGO-97 B12).
 */
export function useTerminalRetry(
  session: WorkbenchTerminalSession | undefined,
  setStatus: (next: ViewStatus) => void,
) {
  const [attempt, setAttempt] = useState(0);
  const renewing = useEnvironmentRenewing();
  const [retryQueued, setRetryQueued] = useState(false);
  if (retryQueued && !renewing) {
    setRetryQueued(false);
    if (session) queueMicrotask(() => session.restart());
    else setAttempt(attempt + 1);
  }

  function retry() {
    setStatus("connecting");
    if (renewing) setRetryQueued(true);
    else if (session) session.restart();
    else setAttempt((value) => value + 1);
  }

  return { attempt, setAttempt, retry };
}

/** Another device just typed: dismiss the notice after 10s (typing locally also clears it immediately). */
export function useNoticeExpiry(
  notice: TakeoverNotice | undefined,
  setNotice: (update: SetStateAction<TakeoverNotice | undefined>) => void,
) {
  const clearNotice = useEffectEvent(() => setNotice(undefined));
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => clearNotice(), 10_000);
    return () => clearTimeout(timer);
  }, [notice]);
}

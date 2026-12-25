import type {
  ChatRow,
  ChatServiceReadOlderResponse,
  ChatServiceWatchResponse,
  ChatStatus,
} from "@sigo/daemon-protocol";

/** What a terminal's Chat view draws, as the Host daemon computed it (ADR-0102). */
export interface ChatState {
  /** The agent's app id. */
  readonly agent: string;
  readonly agentName: string;
  readonly conversation: string;
  readonly rows: readonly ChatRow[];
  /** There are rows before the first one. */
  readonly older: boolean;
  readonly status: ChatStatus;
  /** This device may type into the terminal. */
  readonly mayType: boolean;
  /** The computer's clock minus this device's, in ms, to count time from the computer's times. */
  readonly clock: number;
}

/**
 * One update applied: `changed` adds rows at the end and replaces rows by id, `full` starts over. The Rust client does
 * the same (`sigo-chat-client`), which never asks for 0 rows; `test/fixtures/chat-updates.json` tests both.
 */
export function applyChatUpdate(
  state: ChatState | undefined,
  { now, update }: ChatServiceWatchResponse,
  receivedAt: number,
  /** The watch asked for 0 rows, so `full` says nothing about the ones this device has. */
  statusOnly = false,
): ChatState | undefined {
  const clock = now - receivedAt;
  if (update.case === "changed") {
    if (!state) return undefined;
    const { added, replaced, status } = update.value;
    const byId = new Map(replaced.map((row) => [row.id, row]));
    const rows =
      added.length === 0 && byId.size === 0
        ? state.rows
        : [...state.rows.map((row) => byId.get(row.id) ?? row), ...added];
    return { ...state, rows, status: status ?? state.status, clock };
  }
  if (update.case !== "full" || !update.value.status) return state;
  const { agent, agentName, conversation, rows, older, status, mayType } = update.value;
  if (statusOnly && state?.conversation === conversation && state.rows.length > 0)
    return { ...state, agent, agentName, status, mayType, clock };
  // Older rows this device loaded stay when the new rows go on from them, so a reconnect keeps the reader's place.
  const first = rows[0]?.id;
  const kept =
    state?.conversation === conversation ? state.rows.findIndex((row) => row.id === first) : -1;
  const goesOn = state !== undefined && kept > 0;
  return {
    agent,
    agentName,
    conversation,
    rows: goesOn ? [...state.rows.slice(0, kept), ...rows] : rows,
    older: goesOn ? state.older : older,
    status,
    mayType,
    clock,
  };
}

/** Rows read with ReadOlder, put before the ones shown. */
export function prependOlderRows(
  state: ChatState,
  { rows, older }: ChatServiceReadOlderResponse,
): ChatState {
  const loaded = new Set(state.rows.map((row) => row.id));
  return { ...state, rows: [...rows.filter((row) => !loaded.has(row.id)), ...state.rows], older };
}

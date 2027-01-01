import {
  ChatService,
  isDaemonRpcError,
  StatusCode,
  type ChatDetail,
  type ChatRow,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";

const CALL_DEADLINE_MS = 20_000;

/** A conversation an agent wrote down on its computer. It needs no terminal. */
export interface PastConversationRef {
  /** The agent's app id, such as `claude-code`. */
  readonly agent: string;
  readonly id: string;
}

export interface PastRows {
  readonly rows: readonly ChatRow[];
  readonly older: boolean;
}

/** The newest rows, or those before the row `before`. `undefined` when the computer has the conversation no more. */
export async function readPastRows(
  rpc: DaemonRpcClient,
  conversation: PastConversationRef,
  { before = "", rows, signal }: { before?: string; rows: number; signal?: AbortSignal },
): Promise<PastRows | undefined> {
  try {
    const page = await rpc.unary(
      ChatService.method.readPast,
      { conversation, before, rows },
      { deadlineMs: CALL_DEADLINE_MS, ...(signal && { signal }) },
    );
    return { rows: page.rows, older: page.older };
  } catch (error) {
    if (isDaemonRpcError(error) && error.status === StatusCode.NOT_FOUND) return undefined;
    throw error;
  }
}

/** What a row or a step of a past conversation opens to. */
export async function readPastDetail(
  rpc: DaemonRpcClient,
  conversation: PastConversationRef,
  id: string,
  signal?: AbortSignal,
): Promise<ChatDetail | undefined> {
  const { detail } = await rpc.unary(
    ChatService.method.readPastDetail,
    { conversation, id },
    { deadlineMs: CALL_DEADLINE_MS, ...(signal && { signal }) },
  );
  return detail;
}

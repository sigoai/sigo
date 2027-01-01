import {
  isDaemonRpcError,
  StatusCode,
  TasksService,
  type ChatDetail,
  type ChatRow,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";

const CALL_DEADLINE_MS = 20_000;

/** An Attempt whose agent wrote down what it did. */
export interface AttemptRef {
  readonly taskId: string;
  readonly attemptId: string;
}

export interface AttemptWorkPage {
  readonly rows: readonly ChatRow[];
  readonly older: boolean;
}

/**
 * The newest rows of what an agent did, or those before the row `before`. No terminal is needed and nothing starts.
 * `undefined` when the computer has it no more.
 */
export async function readAttemptWork(
  rpc: DaemonRpcClient,
  { taskId, attemptId }: AttemptRef,
  { before = "", rows, signal }: { before?: string; rows: number; signal?: AbortSignal },
): Promise<AttemptWorkPage | undefined> {
  try {
    const page = await rpc.unary(
      TasksService.method.readAttemptWork,
      { taskId, attemptId, before, rows },
      { deadlineMs: CALL_DEADLINE_MS, ...(signal && { signal }) },
    );
    return { rows: page.rows, older: page.older };
  } catch (error) {
    if (isDaemonRpcError(error) && error.status === StatusCode.NOT_FOUND) return undefined;
    throw error;
  }
}

/** What a row or a step of it opens to. */
export async function readAttemptWorkDetail(
  rpc: DaemonRpcClient,
  { taskId, attemptId }: AttemptRef,
  id: string,
  signal?: AbortSignal,
): Promise<ChatDetail | undefined> {
  const { detail } = await rpc.unary(
    TasksService.method.readAttemptWorkDetail,
    { taskId, attemptId, id },
    { deadlineMs: CALL_DEADLINE_MS, ...(signal && { signal }) },
  );
  return detail;
}

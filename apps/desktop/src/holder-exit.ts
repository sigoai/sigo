/** Whether the process is still running; EPERM means it exists under another user. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/**
 * Watches the single-instance lock holder (e.g. a CLI-started Host daemon) and invokes `onExit` once
 * after it exits. The OS releases the lock when the holder process exits, allowing Desktop to take
 * over management. Returns a cancel function.
 */
export function watchHolderExit(pid: number, onExit: () => void, intervalMs = 500): () => void {
  const timer = setInterval(() => {
    if (alive(pid)) return;
    clearInterval(timer);
    onExit();
  }, intervalMs);
  return () => clearInterval(timer);
}

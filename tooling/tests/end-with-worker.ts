import type { ChildProcess } from "node:child_process";

const running = new Set<ChildProcess>();

/**
 * Ends `child` when the test worker exits. A test that times out while it waits for something never
 * reaches its `finally`, and what it started would stay for good.
 */
export function endWithWorker(child: ChildProcess): void {
  if (running.size === 0) process.on("exit", endAll);
  running.add(child);
  child.once("exit", () => {
    running.delete(child);
    if (running.size === 0) process.off("exit", endAll);
  });
}

function endAll(): void {
  for (const child of running) child.kill();
}

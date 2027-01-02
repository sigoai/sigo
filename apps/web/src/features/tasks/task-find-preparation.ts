import { prepareTaskSearch, type TaskRow } from "@sigo/tasks/contract";

/** Short enough to leave room for a key and its frame in between. */
const SLICE_MS = 8;

/** Reads the Tasks between other work, so that the first letter does not wait for it. Returns how to stop. */
export function prepareTasksInSlices(tasks: readonly TaskRow[]): () => void {
  let next = 0;
  let timer = setTimeout(run);
  function run() {
    const end = performance.now() + SLICE_MS;
    while (next < tasks.length && performance.now() < end) {
      const task = tasks[next];
      if (task) prepareTaskSearch(task);
      next += 1;
    }
    if (next < tasks.length) timer = setTimeout(run);
  }
  return () => clearTimeout(timer);
}

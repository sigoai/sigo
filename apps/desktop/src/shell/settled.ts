import { type Accessor, cleanup, effect, signal, untracked } from "nsh";

/**
 * `source`, up to `delayMs` late. For what nobody looks at while `source` changes: its work then
 * comes after the frame that shows the change, once for all the changes of that time.
 */
export function createSettled<T>(source: Accessor<T>, delayMs: number): Accessor<T> {
  const settled = signal(untracked(source));
  let timer: ReturnType<typeof setTimeout> | undefined;
  effect(() => {
    source();
    timer ??= setTimeout(() => {
      timer = undefined;
      settled.set(untracked(source));
    }, delayMs);
  });
  cleanup(() => clearTimeout(timer));
  return settled;
}

import type { ComponentType } from "react";
import { z } from "zod";

// Counts which components render, for tests of render cost. React reports each commit to the hook that React DevTools
// installs, so production code needs no switch for it. `Profiler` cannot do this: it reports a list row whenever the
// list around it renders, even when `memo` skipped the row. Import this module before React DOM.

interface Fiber {
  readonly elementType: unknown;
  readonly key: string | null;
  readonly flags: number;
  readonly child: Fiber | null;
  readonly sibling: Fiber | null;
  /** The same fiber in the previous commit; null when it has just mounted. */
  readonly alternate: Fiber | null;
}

const fiberSchema = z.custom<Fiber>(
  (value) =>
    typeof value === "object" && value !== null && "flags" in value && "alternate" in value,
);
const rootSchema = z.object({ current: fiberSchema });

/** React sets this flag on a component that it called, and not on one that it skipped. */
const PERFORMED_WORK = 1;

const listeners = new Set<(root: Fiber) => void>();
Object.assign(globalThis, {
  __REACT_DEVTOOLS_GLOBAL_HOOK__: {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberUnmount: () => undefined,
    onCommitFiberRoot(_renderer: number, root: unknown) {
      const { current } = rootSchema.parse(root);
      for (const listener of listeners) listener(current);
    },
  },
});

export interface ComponentRenders {
  /** Components that rendered for the first time. */
  mounted: number;
  /** For each time a mounted component rendered again: the nearest React key, which names the list row. */
  readonly again: string[];
}

/** Counts renders of `component` until the returned function is called. */
export function watchRenders<Props>(component: ComponentType<Props>) {
  const renders: ComponentRenders = { mounted: 0, again: [] };
  function visit(first: Fiber | null, parentKey: string) {
    for (let fiber = first; fiber; fiber = fiber.sibling) {
      const key = fiber.key ?? parentKey;
      if (fiber.elementType === component && fiber.flags & PERFORMED_WORK) {
        if (fiber.alternate) renders.again.push(key);
        else renders.mounted += 1;
      }
      // React keeps the children of a skipped subtree, and with them the flags of an earlier commit.
      if (fiber.child !== fiber.alternate?.child) visit(fiber.child, key);
    }
  }
  const listener = (root: Fiber) => visit(root, "");
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    return renders;
  };
}

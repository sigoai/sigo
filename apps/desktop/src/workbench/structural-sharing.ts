// Structural sharing helpers for NSH desktop view-model slices (ADR-0087, SIGO-1116).
// Reuses unchanged object and array subtree references across Rust -> QuickJS slice updates
// so `<Each>` lists and fine-grained bindings skip unnecessary work.

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively compares `prev` and `next`, returning `prev` (or reusing unchanged nested
 * object/array subtrees from `prev`) whenever values are structurally equal.
 */
export function shareStructurally<T>(prev: T, next: T): T {
  if (Object.is(prev, next)) {
    return prev;
  }

  if (Array.isArray(prev) && Array.isArray(next)) {
    let allSame = prev.length === next.length;
    const shared: unknown[] = [];
    for (let i = 0; i < next.length; i += 1) {
      const nextItem: unknown = next[i];
      if (i < prev.length) {
        const prevItem: unknown = prev[i];
        const merged = shareStructurally(prevItem, nextItem);
        if (!Object.is(merged, prevItem)) {
          allSame = false;
        }
        shared.push(merged);
      } else {
        allSame = false;
        shared.push(nextItem);
      }
    }
    return (allSame ? prev : shared) as T;
  }

  if (isPlainObject(prev) && isPlainObject(next)) {
    const prevKeys = Object.keys(prev);
    const nextKeys = Object.keys(next);
    let allSame = prevKeys.length === nextKeys.length;
    const merged: Record<string, unknown> = {};

    for (const key of nextKeys) {
      const hasPrev = Object.prototype.hasOwnProperty.call(prev, key);
      const nextVal = next[key];
      if (hasPrev) {
        const prevVal = prev[key];
        const sharedVal = shareStructurally(prevVal, nextVal);
        if (!Object.is(sharedVal, prevVal)) {
          allSame = false;
        }
        merged[key] = sharedVal;
      } else {
        allSame = false;
        merged[key] = nextVal;
      }
    }
    return (allSame ? prev : merged) as T;
  }

  return next;
}

/**
 * Structurally shares a keyed list (such as Spaces, Tabs, or Inbox rows) by matching items
 * across insertions, deletions, and reorders via `getKey`. Unchanged items and nested subtrees
 * retain their previous object references; if the whole list is unchanged in order and content,
 * `prev` itself is returned.
 */
export function shareKeyedList<T>(
  prev: readonly T[],
  next: readonly T[],
  getKey: (item: T) => string,
): readonly T[] {
  if (prev === next) {
    return prev;
  }
  if (prev.length === 0 && next.length === 0) {
    return prev;
  }

  const prevByKey = new Map<string, T>();
  for (const item of prev) {
    prevByKey.set(getKey(item), item);
  }

  let allSame = prev.length === next.length;
  const result: T[] = [];

  for (let i = 0; i < next.length; i += 1) {
    const nextItem = next[i];
    if (nextItem === undefined) {
      continue;
    }
    const key = getKey(nextItem);
    const matchedPrev = prevByKey.get(key);
    const sharedItem =
      matchedPrev !== undefined ? shareStructurally(matchedPrev, nextItem) : nextItem;
    if (i >= prev.length || !Object.is(sharedItem, prev[i])) {
      allSame = false;
    }
    result.push(sharedItem);
  }

  return allSame ? prev : result;
}

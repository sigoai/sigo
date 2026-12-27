/** What an item of a list is called, when its list says so: lists are matched by it, not by place. */
function keyOf(value: unknown): string | null {
  if (typeof value !== "object" || value === null || !("key" in value)) return null;
  return typeof value.key === "string" ? value.key : null;
}

function reuseList(previous: readonly unknown[], next: readonly unknown[]): readonly unknown[] {
  const byKey = new Map(previous.map((item) => [keyOf(item), item]));
  const list = next.map((item, index) => {
    const key = keyOf(item);
    return reuse(key === null ? previous[index] : byKey.get(key), item);
  });
  const same = list.length === previous.length && list.every((item, i) => item === previous[i]);
  return same ? previous : list;
}

/**
 * `next`, with every part that equals the one in `previous` replaced by it. The Host sends whole
 * lists, so each is new even when one row of it changed, and signals compare by identity: without
 * this, one changed row draws all of them again. For plain data only.
 */
export function reuse<T>(previous: unknown, next: T): T;
export function reuse(previous: unknown, next: unknown): unknown {
  if (Object.is(previous, next)) return previous;
  if (typeof previous !== "object" || typeof next !== "object" || !previous || !next) return next;
  if (Array.isArray(next)) return Array.isArray(previous) ? reuseList(previous, next) : next;
  if (Array.isArray(previous)) return next;
  const before = new Map(Object.entries(previous));
  const entries = Object.entries(next).map(([name, value]) => [
    name,
    reuse(before.get(name), value),
  ]);
  const same =
    entries.length === before.size &&
    entries.every(
      ([name, value]) => before.has(String(name)) && before.get(String(name)) === value,
    );
  return same ? previous : Object.fromEntries(entries);
}

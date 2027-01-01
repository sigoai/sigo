/** Maps items with at most `limit` running at once, and keeps their order. After a failure it starts nothing
 * new and waits for what is running, so that a retry never overlaps the work of the attempt before it. */
export async function mapConcurrent<Item, Result>(
  items: readonly Item[],
  limit: number,
  run: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const results = new Map<number, Result>();
  const queue = items.entries();
  let failure: { error: unknown } | null = null;
  const work = async () => {
    for (const [index, item] of queue) {
      try {
        results.set(index, await run(item));
      } catch (error) {
        failure ??= { error };
      }
      if (failure) return;
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, work));
  if (failure) throw (failure as { error: unknown }).error;
  return [...results.entries()].sort(([a], [b]) => a - b).map(([, result]) => result);
}

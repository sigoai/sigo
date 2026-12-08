/**
 * Skeleton slot keys. A slot's identity is its **position** rather than data, so keys come from a constant table
 * instead of render-time indices (matching `PLACEHOLDER_SLOT_KEYS` in `OrderBookPanel`). Centralizes the per-screen
 * `Array.from` helper to avoid repeating it five times.
 */
export function skeletonSlotKeys(prefix: string, count: number): readonly string[] {
  return Array.from({ length: count }, (_unused, slot) => `${prefix}-slot-${slot}`);
}

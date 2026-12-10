// Outer fade backdrop for floating controls: fades from the screen background so scrolled content
// softens underneath instead of clipping sharply. Accepts solid hex only (screen backgrounds are always
// solid) and appends `00` for same-hue full transparency - using `transparent` interpolates through gray.
// oxlint-disable-next-line sigo/derive-from-schema -- Gradient fade edge is a UI visual direction, unrelated to layout MovePaneZone.
type FadeEdge = "top" | "bottom";

/**
 * Vertical linear gradient string for RN `experimental_backgroundImage`: `solid` side is opaque,
 * and `at` (top-to-bottom percentage) marks the solid boundary before fading toward the opposite edge.
 */
export function surfaceFade(color: string, solid: FadeEdge, at: number): string {
  const clear = `${color}00`;
  return solid === "top"
    ? `linear-gradient(to bottom, ${color} ${String(at)}%, ${clear})`
    : `linear-gradient(to bottom, ${clear}, ${color} ${String(at)}%)`;
}

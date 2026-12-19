import { type Mode, tokenColor, tokenLiteral } from "@sigo/design-tokens";

/**
 * Resolves a semantic `@sigo/design-tokens` color into a hex or `rgba(...)` string suitable for
 * NSH native style props.
 */
export function resolveNativeColor(name: string, mode: Mode): string {
  const rgba = tokenColor(name, mode);
  if (rgba) {
    const r = Math.min(255, Math.max(0, Math.round(rgba.r * 255)));
    const g = Math.min(255, Math.max(0, Math.round(rgba.g * 255)));
    const b = Math.min(255, Math.max(0, Math.round(rgba.b * 255)));
    if (rgba.alpha >= 0.999) {
      return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
    }
    // oxlint-disable-next-line sigo/shell-visual-literal -- Serializes resolved @sigo/design-tokens tokenColor() RGBA for NSH native style props.
    return `rgba(${r}, ${g}, ${b}, ${rgba.alpha.toFixed(3)})`;
  }
  return tokenLiteral(name, mode) ?? "";
}

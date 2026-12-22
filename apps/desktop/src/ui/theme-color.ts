import { tokenColor } from "@sigo/design-tokens";

const channel = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 255);

/** A token's color in a named theme, whichever theme the app shows now. For previews of a theme. */
export function themeColor(name: string, scheme: "dark" | "light"): string {
  const color = tokenColor(name, `web-${scheme}`);
  if (!color) return "transparent";
  return `rgba(${channel(color.r)},${channel(color.g)},${channel(color.b)},${color.alpha})`;
}

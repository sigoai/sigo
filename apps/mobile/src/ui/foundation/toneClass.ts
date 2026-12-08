// Single source of truth mapping tone -> text color. Keeps only general status colors:
//   - `success` / `warning` map to `status-done` / `status-attention`, `accent` to brand accent;
//   - `neutral` = tertiary text (zero / no data / inactive);
//   - omitted tone = primary text color (semantic-free; scrim states also use this tier).
export type TextTone = "success" | "warning" | "accent" | "destructive" | "neutral";

const TONE_TEXT: Record<TextTone, string> = {
  success: "text-status-done",
  warning: "text-status-attention",
  accent: "text-accent",
  destructive: "text-danger",
  neutral: "text-fg-subtle",
};

/** tone -> text color class name; `undefined` = primary text color. */
export function toneClass(tone: TextTone | undefined): string {
  return tone === undefined ? "text-fg" : TONE_TEXT[tone];
}

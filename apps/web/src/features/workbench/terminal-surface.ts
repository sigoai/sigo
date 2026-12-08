import { terminalFontFamily } from "../settings/terminal-appearance.ts";

// Preparation before mounting the workbench terminal view: preload bundled fonts so the view measures cells with the right metrics.

/** Load bundled JetBrains Mono before measuring cell width so the initial grid is not computed from a fallback font. Local fonts need no loading. */
export async function terminalFontReady(): Promise<void> {
  try {
    await document.fonts.load(`14px ${terminalFontFamily("jetbrains-mono")}`);
  } catch {
    // Fall back to system monospace if font loading fails without blocking the terminal.
  }
}

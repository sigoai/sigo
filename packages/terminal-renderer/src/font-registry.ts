// Renderer module font registration: store one copy of local font bytes per family for each pane's renderer (page Web fonts are directly available on the main thread).
import { LocalFont } from "#wasm";
import type { WebRenderer } from "#wasm";

import type { RendererLocalFont } from "./contract.ts";
import { markDirty } from "./frames.ts";
import { panes } from "./state.ts";

interface StoredLocalFontEntry {
  readonly generation: number;
  readonly raw: readonly {
    readonly family: string;
    readonly style: number;
    readonly bytes: Uint8Array;
  }[];
  readonly fonts: readonly LocalFont[];
}

/** Registered local fonts (keyed by font family list from settings); panes with the same family share the same bytes. */
const localFonts = new Map<string, StoredLocalFontEntry>();
let nextGeneration = 1;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameFontBatch(
  existing: StoredLocalFontEntry | undefined,
  incoming: readonly {
    readonly family: string;
    readonly style: number;
    readonly bytes: Uint8Array;
  }[],
): boolean {
  if (!existing) return incoming.length === 0;
  if (existing.raw.length !== incoming.length) return false;
  return existing.raw.every((item, index) => {
    const next = incoming[index];
    return (
      next !== undefined &&
      item.family === next.family &&
      item.style === next.style &&
      sameBytes(item.bytes, next.bytes)
    );
  });
}

/** Register the local fonts matching a pane's font setting onto its shared glyph cache (idempotent per batch generation); skip individual unusable font files. */
export function registerLocalFonts(target: WebRenderer, family: string): void {
  const entry = localFonts.get(family);
  const generation = entry?.generation ?? 0;
  if (!target.beginLocalFonts(generation)) return;
  for (const font of entry?.fonts ?? []) {
    try {
      target.addFont(font);
    } catch (error) {
      console.warn(`Renderer skipped local font ${family}:`, error);
    }
  }
}

/** Local fonts for a font family arrived: replace the stored copy when changed and re-register once per shared glyph cache across panes with that family. */
export function storeLocalFonts(family: string, fonts: readonly RendererLocalFont[]): void {
  const normalized = fonts.map((font) => ({
    family: font.family,
    style: font.style,
    bytes: new Uint8Array(font.data),
  }));
  const previous = localFonts.get(family);
  if (sameFontBatch(previous, normalized)) return;
  for (const old of previous?.fonts ?? []) old.free();
  const generation = nextGeneration;
  nextGeneration += 1;
  localFonts.set(family, {
    generation,
    raw: normalized,
    fonts: normalized.map((font) => new LocalFont(font.bytes, font.family, font.style)),
  });
  for (const pane of panes.values()) {
    if (!pane.renderer || pane.look?.fontFamily !== family) continue;
    registerLocalFonts(pane.renderer, family);
    markDirty(pane);
  }
}

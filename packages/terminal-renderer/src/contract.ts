// Shared types between the renderer host (client.ts, surface.ts) and the renderer module (core.ts).
// Both run on the main thread (ADR-0028: main-thread submission so the single canvas presents in the same frame as DOM), so the host calls the module's
// typed methods directly (see RendererCore in client-types.ts); there is no message protocol to validate. React-free; DOM types are checked at compile time only.
// The module is a page singleton shared across hosts: one WebGPU device per page, all main-area panes draw onto a single canvas (SIGO-286),
// with page-unique pane and surface IDs.
// The module reports back through RendererEvent: backend (chosen backend for a host) / ready / unavailable (neither WebGPU nor WebGL2 available, or wasm not built;
// without pane, applies to that host or all panes) / error (terminal error such as device loss; without pane, applies to all panes) / presented (single canvas
// finished drawing a frame) / rendered (timing report per drawn frame when report is enabled, for performance gates) / text (reply to a text read).

export const RENDERER_CURSOR_STYLES = ["block", "bar", "underline"] as const;

/** Appearance required by the renderer module to draw a pane. */
export interface RendererLook {
  /** Cell metrics (CSS pixels, measured by the terminal view from the same source as cellSize). */
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly baseline: number;
  readonly dpr: number;
  readonly fontFamily: string;
  readonly fontSize: number;
  /** 0xRRGGBB: default foreground, pane background, cursor color, and 16-color palette. */
  readonly foreground: number;
  readonly background: number;
  readonly cursor: number;
  readonly palette: readonly number[];
  readonly cursorStyle: (typeof RENDERER_CURSOR_STYLES)[number];
  readonly focused: boolean;
  /** Cursor blink: the renderer module toggles visibility every 530ms and redraws only the cursor (SIGO-185). */
  readonly cursorBlink: boolean;
  readonly selectionBackground: number;
  readonly selectionForeground: number;
}

/** Per-file size cap for local font files: larger collections (such as full CJK font suites) stay out of the Rust font stack and fall back to browser font rendering. */
export const LOCAL_FONT_MAX_BYTES: number = 32 * 1024 * 1024;

/** One local font file: family name, style (1 bold, 2 italic), and raw bytes. */
export interface RendererLocalFont {
  readonly family: string;
  readonly style: number;
  readonly data: ArrayBuffer;
}

/** Grapheme-encoded cells: 3 words per cell, with code points concatenated in text (format defined by ExternalRendererOverlay in @sigo/terminal-view). */
interface PackedCells {
  readonly cells: Uint32Array;
  readonly text: string;
}

/** Predictive echo (SIGO-191): predicted cells (same encoding as PackedCells) and predicted cursor. */
interface Prediction extends PackedCells {
  readonly cursor: { readonly col: number; readonly row: number } | null;
}

/** Search matches (SIGO-192): 4 words each `[startRow, startCol, endRow, endCol]` (viewport coordinates); `active` is the active match index (-1 = none). */
interface Matches {
  readonly spans: Uint32Array;
  readonly active: number;
}

/** Interaction overlay (SIGO-185): selection, hovered link, scrollbar, preedit, and scrollback history pushed as a whole from the main-thread terminal view. */
export interface RendererOverlay {
  readonly history: (PackedCells & { readonly rows: number; readonly cols: number }) | null;
  readonly selection: {
    readonly startRow: number;
    readonly startCol: number;
    readonly endRow: number;
    readonly endCol: number;
    readonly rectangle?: boolean | undefined;
  } | null;
  readonly link: {
    readonly row: number;
    readonly startCol: number;
    readonly endCol: number;
  } | null;
  /** CSS pixels within the viewport. */
  readonly scrollbar: {
    readonly left: number;
    readonly trackTop: number;
    readonly trackHeight: number;
    readonly thumbTop: number;
    readonly thumbHeight: number;
    readonly opacity: number;
    readonly scrolled: boolean;
  } | null;
  readonly preedit: PackedCells | null;
  readonly prediction?: Prediction | null | undefined;
  /** SIGO-192: sub-row scroll offset (CSS pixels, less than one row). */
  readonly scroll?: number | undefined;
  /** SIGO-304: whole lines scrolled back into history (kitty images move with the text). Defaults to 0. */
  readonly offset?: number | undefined;
  readonly matches?: Matches | null | undefined;
}

/** Rendering backend: WebGPU (one device draws all panes), or WebGL2 fallback when WebGPU is unavailable (one GL context per single canvas). */
export const RENDERER_BACKENDS: readonly ["webgpu", "webgl2"] = ["webgpu", "webgl2"] as const;
export type RendererBackend = (typeof RENDERER_BACKENDS)[number];

/** Backend preference: auto tries WebGPU first and falls back to WebGL2 if no adapter is available; webgl2 forces fallback (for tests and troubleshooting). */
export const RENDERER_BACKEND_PREFERENCES: readonly ["auto", "webgl2"] = [
  "auto",
  "webgl2",
] as const;
export type RendererBackendPreference = (typeof RENDERER_BACKEND_PREFERENCES)[number];

/** Per-corner radii (device pixels, clockwise from top-left) for rounded pane clipping on the single canvas. */
export interface SurfaceRadius {
  readonly tl: number;
  readonly tr: number;
  readonly br: number;
  readonly bl: number;
}

/** Visual content scale factor applied to a pane during FLIP layout transitions (defaults to 1, 1). */
export interface SurfaceScale {
  readonly x: number;
  readonly y: number;
}

/** Where a pane is drawn on the single canvas for this frame: clip rect (device pixels), grid origin within the clip rect, optional corner radii, and optional visual scale. */
export interface SurfacePlacement {
  readonly pane: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly originX: number;
  readonly originY: number;
  readonly radius?: SurfaceRadius;
  readonly scale?: SurfaceScale;
}

/** Paint of a vector icon layer on the wire to the renderer: `0xRRGGBBAA`, the icon tint, or a user-space linear gradient. */
export type SurfaceIconPaint =
  | number
  | "current"
  | {
      readonly from: readonly [number, number];
      readonly to: readonly [number, number];
      readonly stops: readonly (readonly [number, number])[];
    };

/** A vector icon definition for native pane chrome (SIGO-529): viewBox and SVG path layers. */
export interface SurfaceIcon {
  readonly viewBox: readonly [number, number, number, number];
  readonly layers: readonly {
    readonly path: string;
    readonly fill?: SurfaceIconPaint;
    readonly evenOdd?: boolean;
    readonly stroke?: SurfaceIconPaint;
    readonly strokeWidth?: number;
    readonly cap?: "butt" | "round" | "square";
    readonly join?: "miter" | "round" | "bevel";
    readonly blur?: number;
    readonly clip?: string;
  }[];
}

/** One native chrome draw above the panes this frame (SIGO-529): device pixels, colors `0xRRGGBBAA`. */
export type SurfaceChromeDraw =
  | {
      readonly kind: "rect";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly radius: readonly [number, number, number, number];
      readonly fill: number;
      readonly stroke: number;
      readonly strokeWidth: number;
    }
  | {
      readonly kind: "text";
      readonly text: string;
      /** Font size in device pixels (bundled Inter, drawn through the renderer's glyph atlas). */
      readonly size: number;
      /** Weight 600 (SemiBold) instead of 400. */
      readonly bold: boolean;
      readonly color: number;
      readonly x: number;
      readonly baseline: number;
      readonly clipLeft: number;
      readonly clipRight: number;
    }
  | {
      readonly kind: "icon";
      readonly icon: number;
      readonly x: number;
      readonly y: number;
      readonly size: number;
      readonly tint: number;
    };

/** Native chrome of one layout: draws in paint order, icon definitions first seen by this surface, and whether cached sprites are stale. */
export interface SurfaceChromeFrame {
  readonly draws: readonly SurfaceChromeDraw[];
  readonly icons: readonly { readonly id: number; readonly icon: SurfaceIcon }[];
  /** Tokens or the UI font changed: drop cached text and icon sprites before drawing. */
  readonly clear: boolean;
}

/** Events reported by the renderer module. */
export type RendererEvent =
  | { readonly kind: "backend"; readonly host: number; readonly backend: RendererBackend }
  | { readonly kind: "ready"; readonly pane: number }
  // Single canvas finished presenting a frame (SIGO-286): seq is the latest layout applied in this frame; drawMs is time spent building the scene, encoding, and submitting.
  | {
      readonly kind: "presented";
      readonly surface: number;
      readonly seq: number;
      readonly drawMs: number;
    }
  // Without pane: if host is set, applies to all panes of that host (backend selection failed); otherwise applies to all panes.
  | {
      readonly kind: "unavailable";
      readonly pane?: number;
      readonly host?: number;
      readonly reason: string;
    }
  | { readonly kind: "error"; readonly pane?: number; readonly message: string }
  | { readonly kind: "text"; readonly pane: number; readonly id: number; readonly text: string }
  | {
      readonly kind: "rendered";
      readonly pane: number;
      /** Count of pane updates received by the renderer module when drawing this frame, including opening the pane, skipping text readbacks. Used on the host side to confirm appearance is drawn. */
      readonly seq: number;
      /** Screen SAB sequence number drawn in this frame (-1 = no screen attached or nothing read yet). Used on the host side to confirm SAB contents are drawn. */
      readonly screen: number;
      /** Number of pulls from the screen SAB during this frame (pulled only when the sequence number changed). */
      readonly frames: number;
      /** Time spent pulling those SAB rows and passing them to wasm (ms, inside the renderer module). */
      readonly applyMs: number;
      /** Time spent building the scene, uploading, encoding, and submitting. */
      readonly renderMs: number;
      /** Total time from the start of the draw batch until the GPU completes this frame (panes in the same batch share one GPU completion). */
      readonly gpuMs: number;
    };

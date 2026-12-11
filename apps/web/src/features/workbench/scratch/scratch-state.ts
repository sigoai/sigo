import type { TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

/** Default Scratch sheet height as a fraction of the pane grid height (Decision 0113). */
export const SCRATCH_DEFAULT_HEIGHT_RATIO = 0.4;
/** Minimum Scratch sheet height in pixels so the header and a usable terminal remain visible. */
export const SCRATCH_MIN_HEIGHT_PX = 120;
/** Maximum non-zoomed Scratch sheet height as a fraction of the pane grid height. */
export const SCRATCH_MAX_HEIGHT_RATIO = 0.85;
/** Upper bound for persisted pixel height (registered in docs/agents/storage-dictionary.md). */
export const SCRATCH_MAX_STORED_HEIGHT_PX = 4000;
/** Outset on free edges to cover pane borders and Needs-you rings (ScratchTerminal.dc.html). */
export const SCRATCH_OUTSET_PX = 2;
/** Device-local remembered Scratch sheet pixel height (docs/agents/storage-dictionary.md). */
export const SCRATCH_HEIGHT_STORAGE_KEY = "sigo:scratch-height";

const storedScratchHeightSchema = z
  .string()
  .regex(/^\d+$/)
  .transform((raw) => Number.parseInt(raw, 10))
  .pipe(z.number().int().min(SCRATCH_MIN_HEIGHT_PX).max(SCRATCH_MAX_STORED_HEIGHT_PX));

export interface ScratchSession {
  readonly reference: TerminalReference;
  readonly root: string;
  readonly name: string;
}

export interface ScratchState {
  readonly open: boolean;
  readonly zoomed: boolean;
  readonly environmentId: string | null;
  readonly loading: boolean;
  readonly session: ScratchSession | null;
  readonly error: string | null;
}

export const INITIAL_SCRATCH_STATE: ScratchState = {
  open: false,
  zoomed: false,
  environmentId: null,
  loading: false,
  session: null,
  error: null,
};

export function clampScratchHeight(height: number): number {
  if (!Number.isFinite(height)) return SCRATCH_MIN_HEIGHT_PX;
  return Math.max(
    SCRATCH_MIN_HEIGHT_PX,
    Math.min(SCRATCH_MAX_STORED_HEIGHT_PX, Math.round(height)),
  );
}

export function clampScratchHeightForGrid(height: number, gridHeight: number): number {
  const safeGrid = Number.isFinite(gridHeight) ? Math.max(0, Math.floor(gridHeight)) : 0;
  if (safeGrid === 0) return 0;
  const minClamped = Math.min(SCRATCH_MIN_HEIGHT_PX, safeGrid);
  const maxClamped = Math.max(minClamped, Math.floor(safeGrid * SCRATCH_MAX_HEIGHT_RATIO));
  const raw = Number.isFinite(height)
    ? Math.round(height)
    : Math.round(safeGrid * SCRATCH_DEFAULT_HEIGHT_RATIO);
  return Math.min(maxClamped, Math.max(minClamped, raw));
}

export function readStoredScratchHeight(): number | undefined {
  try {
    const raw = localStorage.getItem(SCRATCH_HEIGHT_STORAGE_KEY);
    if (raw === null) return undefined;
    const parsed = storedScratchHeightSchema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  } catch {
    // Storage disabled: fall back to the default 40% grid height ratio.
    return undefined;
  }
}

export interface ScratchConnectionState {
  readonly coreLost: boolean;
  readonly offline: boolean;
}

/**
 * Derive Scratch's core-lost vs offline presentation from resolved connection scopes (Decision 0113, SIGO-608):
 * both local core loss and remote host core loss place an open Scratch sheet into core-lost state, while
 * transport loss (Host daemon unreachable or Relay disconnected) marks the entry offline.
 */
export function resolveScratchConnectionState(
  scopes: {
    readonly transportLost: boolean;
    readonly localCoreLost: boolean;
    readonly remoteCoreLost: boolean;
  },
  hasDirectory: boolean,
): ScratchConnectionState {
  const coreLost = (scopes.localCoreLost || scopes.remoteCoreLost) && hasDirectory;
  const offline =
    (scopes.transportLost || scopes.localCoreLost || scopes.remoteCoreLost) && !coreLost;
  return { coreLost, offline };
}

export function writeStoredScratchHeight(height: number): void {
  const clamped = clampScratchHeight(height);
  try {
    localStorage.setItem(SCRATCH_HEIGHT_STORAGE_KEY, String(clamped));
  } catch {
    // Persistence failure should not block dragging the Scratch handle in memory.
  }
}

// Canvas painting for the single-canvas stage: title bars, divider accents, drag dim wash, and the
// hand-off that hides DOM title bar ink once the renderer shows chrome. No layout reads happen here:
// everything is computed from stage geometry produced by canvas-stage-layout.ts.
import type {
  PaneChrome,
  SurfaceDivider,
  SurfaceLayout,
  SurfaceTitleBar,
} from "@sigo/terminal-renderer/client";

import { effectivePaneRects, place } from "./canvas-stage-geometry.ts";
import { dividerKey, isPresented, type StageState, type TabKey } from "./canvas-stage-model.ts";
import type { DividerGeometry, Rect } from "./pane-layout.ts";

/** Title bar content equality (cards republish on every render; only real changes redraw). */
function sameChrome(a: PaneChrome, b: PaneChrome): boolean {
  return (
    a.focused === b.focused &&
    Boolean(a.solo) === Boolean(b.solo) &&
    a.title === b.title &&
    a.titleEditorWidth === b.titleEditorWidth &&
    a.titleGroupWidth === b.titleGroupWidth &&
    a.subtitle === b.subtitle &&
    a.icon === b.icon &&
    a.status === b.status &&
    a.muted === b.muted &&
    a.caption === b.caption &&
    a.menu === b.menu &&
    a.views === b.views &&
    a.grid?.cols === b.grid?.cols &&
    a.grid?.rows === b.grid?.rows
  );
}

/** Structured title bar content for one pane's card (`undefined` when the card unmounts); redraws when it changed. */
export function setPaneChrome(
  state: StageState,
  tab: TabKey,
  pane: string,
  chrome: PaneChrome | undefined,
): void {
  const previous = state.paneChrome.get(tab, pane);
  if (!chrome) {
    if (!previous) return;
    state.paneChrome.delete(tab, pane);
  } else {
    if (previous && sameChrome(previous, chrome)) return;
    state.paneChrome.set(tab, pane, chrome);
  }
  if (isPresented(state, tab)) repaintChrome(state);
}

/** Title bars, divider accent lines, and the drag dim of the presented tabs, in surface coordinates (no DOM reads). */
function chromeLayout(state: StageState): Pick<SurfaceLayout, "titleBars" | "dividers" | "dims"> {
  const titleBars: SurfaceTitleBar[] = [];
  const dividers: SurfaceDivider[] = [];
  const dims: Rect[] = [];
  const now = performance.now();
  for (const [key, tab] of state.tabs) {
    const geometry = tab.geometry;
    const paneRects = effectivePaneRects(state, key, tab);
    if (!tab.presented || !geometry || !paneRects) continue;
    for (const [pane, rect] of paneRects) {
      const chrome = state.paneChrome.get(key, pane);
      const leaf = state.leaves.get(key, pane);
      if (!chrome || leaf?.hidden) continue;
      const titleBar: SurfaceTitleBar = {
        rect,
        chrome,
        ...(chrome.status === "active" &&
          leaf && {
            placeActiveStatus(left: number) {
              const offset = `${left}px`;
              if (leaf.style.getPropertyValue("--pane-active-status-x") !== offset)
                leaf.style.setProperty("--pane-active-status-x", offset);
            },
          }),
      };
      titleBars.push(titleBar);
    }
    if (!state.shellMotionActive)
      for (const divider of geometry.dividers) {
        const element = state.dividers.get(key, dividerKey(divider.splitId, divider.index));
        const alpha = element ? state.accents.opacity(element, now) : 0;
        if (alpha > 0)
          dividers.push({ rect: divider.rect, axis: divider.vertical ? "column" : "row", alpha });
      }
    if (state.dimmed?.tab === key) {
      const rect = paneRects.get(state.dimmed.pane);
      if (rect && !state.leaves.get(key, state.dimmed.pane)?.hidden) dims.push(rect);
    }
  }
  return { titleBars, dividers, dims };
}

/** Hand this frame to the canvas; once the first frame with title bars is on screen, hide DOM title bar ink in the same task (no frame shows both or neither). */
export function present(state: StageState): number {
  const surfaceWidth = state.shellMotionActive
    ? Math.max(state.size.width, state.shellMaxWidth)
    : state.size.width;
  const chrome = chromeLayout(state);
  const seq = state.surface.layout({
    width: surfaceWidth,
    height: state.size.height,
    panes: state.placements,
    ...chrome,
  });
  if (chrome.titleBars?.length && !state.chromeShown) {
    state.chromeShown = true;
    void state.surface.whenPresented(seq).then(
      () => {
        if (!state.disposed) state.element.dataset.canvasChrome = "";
      },
      () => undefined,
    );
  }
  return seq;
}

/** Title bar content or theme changed without a relayout: repaint title bars against the current geometry. */
export function repaintChrome(state: StageState): void {
  if (state.disposed || !state.active) return;
  state.seq = present(state);
  if (state.last) state.last = { ...state.last, seq: state.seq };
}

/** Follow divider accent fades frame by frame until they settle. */
export function followFade(state: StageState): void {
  state.fadeFrame = 0;
  if (state.disposed || !state.active) return;
  repaintChrome(state);
  if (state.accents.fading()) state.fadeFrame = requestAnimationFrame(() => followFade(state));
}

export function placeDivider(state: StageState, tab: TabKey, divider: DividerGeometry) {
  const element = state.dividers.get(tab, dividerKey(divider.splitId, divider.index));
  if (element) place(element, divider.rect);
}

/** Paint or clear the dragged-pane dim wash on the single canvas (Decision 0082). */
export function setDimmedPane(state: StageState, tab: TabKey, paneId: string | undefined): void {
  const next = paneId ? { tab, pane: paneId } : undefined;
  if (state.dimmed?.tab === next?.tab && state.dimmed?.pane === next?.pane) return;
  state.dimmed = next;
  repaintChrome(state);
}

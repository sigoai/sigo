import type { LayoutNode } from "@sigo/layout/contract";
import type {
  SurfaceLayout,
  TerminalRenderer,
  TerminalRendererSurface,
} from "@sigo/terminal-renderer/client";
import type { TerminalGrid } from "@sigo/terminals/contract";
import { useEffect, useRef, useState } from "react";

import { CanvasStage, tabKey } from "../../features/workbench/canvas-stage.ts";
import type { Rect } from "../../features/workbench/pane-layout.ts";
import { Button, PaneCard } from "../../ui/index.ts";

interface LayoutPreset {
  readonly id: string;
  readonly label: string;
  readonly root: LayoutNode;
}

const INITIAL_PRESET: LayoutPreset = {
  id: "split-left",
  label: "Split 30 / 70",
  root: {
    type: "row",
    id: "root",
    children: [
      { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      { type: "block", id: "pane-b", size: { weight: 7 }, content: { terminal: "term-b" } },
    ],
  },
};

const SWAPPED_PRESET: LayoutPreset = {
  id: "split-swapped",
  label: "Swap 70 / 30",
  root: {
    type: "row",
    id: "root",
    children: [
      { type: "block", id: "pane-b", size: { weight: 3 }, content: { terminal: "term-b" } },
      { type: "block", id: "pane-a", size: { weight: 7 }, content: { terminal: "term-a" } },
    ],
  },
};

const STACKED_PRESET: LayoutPreset = {
  id: "stacked",
  label: "Stack top / bottom",
  root: {
    type: "column",
    id: "root",
    children: [
      { type: "block", id: "pane-a", size: { weight: 4 }, content: { terminal: "term-a" } },
      { type: "block", id: "pane-b", size: { weight: 6 }, content: { terminal: "term-b" } },
    ],
  },
};

const THREE_WAY_PRESET: LayoutPreset = {
  id: "three-way",
  label: "Nested 3-pane",
  root: {
    type: "row",
    id: "root",
    children: [
      { type: "block", id: "pane-c", size: { weight: 4 }, content: { terminal: "term-c" } },
      {
        type: "column",
        id: "right-col",
        size: { weight: 6 },
        children: [
          { type: "block", id: "pane-a", size: { weight: 5 }, content: { terminal: "term-a" } },
          { type: "block", id: "pane-b", size: { weight: 5 }, content: { terminal: "term-b" } },
        ],
      },
    ],
  },
};

const PRESETS: readonly LayoutPreset[] = [
  INITIAL_PRESET,
  SWAPPED_PRESET,
  STACKED_PRESET,
  THREE_WAY_PRESET,
];

const PANES = [
  {
    id: "pane-a",
    title: "Claude",
    agent: "claude" as const,
    lines: ["$ pnpm vitest run canvas-stage", "PASS 13/13 assertions", "Ready for FLIP transition"],
  },
  {
    id: "pane-b",
    title: "Codex",
    agent: "codex" as const,
    lines: ["$ cargo test --workspace", "test gpu::tests::scale ... ok", "0 warnings, 0 errors"],
  },
  {
    id: "pane-c",
    title: "Shell",
    agent: undefined,
    lines: ["$ git status -sb", "## feat/sigo-435", "clean working tree"],
  },
] as const;

const DEBUG_TAB = tabKey("debug-space", "debug-tab");

interface PaneStats {
  readonly reports: number;
  readonly grid: TerminalGrid | undefined;
}

/**
 * Lightweight Canvas 2D surface for manual visual inspection of CanvasStage.transitionPanes:
 * paints each pane's clip rect with visual content scaling (`pane.scale`) and chrome bitmaps
 * without requiring WebGPU or cross-origin isolated SharedArrayBuffer headers.
 */
function createPreviewSurface(
  labels: ReadonlyMap<TerminalRenderer, readonly string[]>,
  onScaleSample: (summary: string) => void,
): TerminalRendererSurface {
  let host: HTMLElement | undefined;
  let canvas: HTMLCanvasElement | undefined;
  let seq = 0;
  const images = new WeakMap<
    ReturnType<TerminalRendererSurface["createImage"]>,
    { source?: HTMLCanvasElement; width: number; height: number }
  >();

  const drawFrame = (frame: SurfaceLayout) => {
    if (!host || !canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(frame.width * dpr));
    const height = Math.max(1, Math.round(frame.height * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${frame.width}px`;
      canvas.style.height = `${frame.height}px`;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const style = getComputedStyle(host);
    const bg = style.getPropertyValue("--surface-card").trim() || "Canvas";
    const fg = style.getPropertyValue("--fg").trim() || "CanvasText";
    const muted = style.getPropertyValue("--fg-muted").trim() || "GrayText";
    const font = style.getPropertyValue("--font-mono").trim() || "monospace";

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const scaleSummary: string[] = [];
    for (const pane of frame.panes) {
      const { clip, origin, scale } = pane;
      const sx = scale?.x ?? 1;
      const sy = scale?.y ?? 1;
      if (scale) scaleSummary.push(`${sx.toFixed(2)}x${sy.toFixed(2)}`);
      ctx.save();
      ctx.beginPath();
      ctx.rect(clip.x, clip.y, clip.width, clip.height);
      ctx.clip();
      ctx.fillStyle = bg;
      ctx.fillRect(clip.x, clip.y, clip.width, clip.height);
      ctx.translate(clip.x, clip.y);
      ctx.scale(sx, sy);
      ctx.font = `12px ${font}`;
      ctx.textBaseline = "top";
      const lines = labels.get(pane.renderer) ?? [];
      lines.forEach((line, index) => {
        ctx.fillStyle = index === 0 ? fg : muted;
        ctx.fillText(line, origin.x, origin.y + index * 18);
      });
      ctx.restore();
    }
    for (const item of frame.chrome ?? []) {
      const entry = images.get(item.image);
      if (!entry?.source || !entry.width || !entry.height) continue;
      ctx.drawImage(
        entry.source,
        0,
        0,
        entry.width,
        entry.height,
        item.x,
        item.y,
        entry.width / dpr,
        entry.height / dpr,
      );
    }
    onScaleSample(scaleSummary.length ? scaleSummary.join(" / ") : "1.00x1.00 (settled)");
  };

  return {
    attach(container) {
      host = container;
      const next = document.createElement("canvas");
      next.dataset.terminalSurface = "";
      next.style.position = "absolute";
      next.style.inset = "0";
      next.style.pointerEvents = "none";
      next.style.zIndex = "1";
      container.prepend(next);
      canvas = next;
    },
    setParked() {},
    createRenderer() {
      return {
        attach: () => undefined,
        configure: () => undefined,
        overlay: () => undefined,
        attachScreen: () => undefined,
        putKittyImage: () => undefined,
        status: Promise.resolve({ kind: "ready" }),
        whenRendered: () => Promise.reject(new Error("unused in debug preview")),
        readText: () => Promise.resolve(""),
        observePresented: () => () => undefined,
        noteInput: () => undefined,
        dispose: () => undefined,
      };
    },
    createImage() {
      const record: { source?: HTMLCanvasElement; width: number; height: number } = {
        width: 0,
        height: 0,
      };
      const image = {
        update(source: HTMLCanvasElement, width: number, height: number) {
          record.source = source;
          record.width = width;
          record.height = height;
        },
        dispose() {
          delete record.source;
        },
      };
      images.set(image, record);
      return image;
    },
    layout(frame) {
      seq += 1;
      drawFrame(frame);
      return seq;
    },
    whenPresented(target) {
      return Promise.resolve({ seq: Math.max(seq, target), drawMs: 0 });
    },
    dispose() {
      canvas?.remove();
      canvas = undefined;
      host = undefined;
    },
  };
}

export function CanvasTransitionDebugPage() {
  const stageHostRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<CanvasStage | undefined>(undefined);
  const leafRefs = useRef(new Map<string, HTMLDivElement>());
  const viewportRefs = useRef(new Map<string, HTMLDivElement>());
  const interruptTimerRef = useRef<number | undefined>(undefined);

  const [presetId, setPresetId] = useState(INITIAL_PRESET.id);
  const [scaleReadout, setScaleReadout] = useState("1.00x1.00 (settled)");
  const [stats, setStats] = useState<Record<string, PaneStats>>({
    "pane-a": { reports: 0, grid: undefined },
    "pane-b": { reports: 0, grid: undefined },
    "pane-c": { reports: 0, grid: undefined },
  });

  useEffect(() => {
    const host = stageHostRef.current;
    const tree = treeRef.current;
    if (!host || !tree) return;

    const labels = new Map<TerminalRenderer, readonly string[]>();
    const surface = createPreviewSurface(labels, setScaleReadout);
    const stage = new CanvasStage(host, surface);
    stageRef.current = stage;

    stage.setTab(DEBUG_TAB, {
      element: tree,
      root: INITIAL_PRESET.root,
      expanded: undefined,
      presented: true,
    });

    const unregisters: Array<() => void> = [];
    for (const pane of PANES) {
      const leaf = leafRefs.current.get(pane.id);
      const viewport = viewportRefs.current.get(pane.id);
      if (leaf) stage.registerLeaf(DEBUG_TAB, pane.id, leaf);
      if (viewport) {
        const renderer = surface.createRenderer();
        labels.set(renderer, pane.lines);
        const unregister = stage.registerPane({
          renderer,
          viewport,
          cell: () => ({ width: 8, height: 18 }),
          onGrid: (grid) => {
            setStats((prev) => ({
              ...prev,
              [pane.id]: {
                reports: (prev[pane.id]?.reports ?? 0) + 1,
                grid,
              },
            }));
          },
        });
        if (unregister) unregisters.push(unregister);
      }
    }

    return () => {
      window.clearTimeout(interruptTimerRef.current);
      for (const unregister of unregisters) unregister();
      stage.dispose();
      stageRef.current = undefined;
    };
  }, []);

  const snapshotCurrentRects = (stage: CanvasStage): Map<string, Rect> => {
    const rects = new Map<string, Rect>();
    for (const pane of PANES) {
      const rect = stage.paneRect(DEBUG_TAB, pane.id);
      if (rect) rects.set(pane.id, rect);
    }
    return rects;
  };

  const triggerPreset = (next: LayoutPreset) => {
    window.clearTimeout(interruptTimerRef.current);
    const stage = stageRef.current;
    if (!stage) return;
    const fromRects = snapshotCurrentRects(stage);
    setPresetId(next.id);
    stage.transitionPanes(DEBUG_TAB, fromRects, { root: next.root });
  };

  const triggerInterruptDemo = () => {
    window.clearTimeout(interruptTimerRef.current);
    const stage = stageRef.current;
    if (!stage) return;
    setPresetId(SWAPPED_PRESET.id);
    stage.transitionPanes(DEBUG_TAB, snapshotCurrentRects(stage), { root: SWAPPED_PRESET.root });
    interruptTimerRef.current = window.setTimeout(() => {
      setPresetId(STACKED_PRESET.id);
      stage.transitionPanes(DEBUG_TAB, snapshotCurrentRects(stage), { root: STACKED_PRESET.root });
    }, 120);
  };

  return (
    <main className="flex flex-col gap-4 p-6" data-debug-entry="canvas-transition">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="m-0 text-sm font-semibold text-fg">CanvasStage FLIP Transitions</h1>
          <p className="m-0 text-xs text-fg-muted">
            Trigger pane transitions and confirm PTY grids report once on settle while terminal
            content scales smoothly in flight.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((preset) => (
            <Button
              key={preset.id}
              type="button"
              size="small"
              variant={presetId === preset.id ? "primary" : "outline"}
              onClick={() => triggerPreset(preset)}
            >
              {preset.label}
            </Button>
          ))}
          <Button type="button" size="small" variant="secondary" onClick={triggerInterruptDemo}>
            Interrupt mid-flight
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-4 rounded-row border border-line bg-surface-card px-3 py-2 text-xs text-fg-muted">
        <span>
          Content scale: <strong className="font-mono text-fg">{scaleReadout}</strong>
        </span>
        {PANES.map((pane) => {
          const item = stats[pane.id];
          const gridText = item?.grid ? `${item.grid.cols}x${item.grid.rows}` : "-";
          return (
            <span key={pane.id}>
              {pane.title}:{" "}
              <strong className="font-mono text-fg">
                {item?.reports ?? 0} reports ({gridText})
              </strong>
            </span>
          );
        })}
      </div>

      <div
        ref={stageHostRef}
        className="workspace-stage relative h-96 w-full overflow-hidden rounded-card border border-line bg-surface-ground"
      >
        <div
          ref={treeRef}
          className="workspace-tree relative h-full w-full"
          data-engine-layout=""
          data-scene-space="debug-space"
          data-scene-tab="debug-tab"
        >
          {PANES.map((pane) => {
            const visible =
              presetId === "three-way" || pane.id === "pane-a" || pane.id === "pane-b";
            return (
              <div
                key={pane.id}
                ref={(el) => {
                  if (el) leafRefs.current.set(pane.id, el);
                  else leafRefs.current.delete(pane.id);
                }}
                className="layout-leaf absolute"
                data-layout-pane={pane.id}
                hidden={!visible}
              >
                <PaneCard
                  title={pane.title}
                  agent={pane.agent}
                  status="idle"
                  focused={pane.id === "pane-a"}
                >
                  <div
                    ref={(el) => {
                      if (el) viewportRefs.current.set(pane.id, el);
                      else viewportRefs.current.delete(pane.id);
                    }}
                    className="terminal-viewport relative h-full w-full"
                  />
                </PaneCard>
              </div>
            );
          })}
        </div>
      </div>
    </main>
  );
}

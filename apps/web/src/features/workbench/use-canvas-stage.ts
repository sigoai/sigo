// Single-canvas stage (ADR-0028, SIGO-286): the workbench main area and standalone terminal page (`.workspace-stage`) each create one single canvas and layout engine;
// Pane connections locate it from the DOM element (canvasStageFor) and open a renderer on top of it.
// Rendering commits on the main thread (parsing stays in the worker) so it presents in the same frame as the sidebar and Tab bar (ADR-0028).
import {
  createTerminalRendererHost,
  type RendererBackendPreference,
} from "@sigo/terminal-renderer/client";
import { useEffectEvent, useLayoutEffect, useState } from "react";

import { CanvasStage } from "./canvas-stage.ts";
import { useShellMotionController } from "./desk-shell.tsx";

/**
 * Test and troubleshooting override to force the rendering backend (SIGO-292, ADR-0028): when set to `webgl2` in localStorage,
 * skip probing WebGPU and draw all Panes using a single WebGL2 context on the single canvas; E2E WebGL2 variants rely on this.
 * The chosen backend is recorded on `data-canvas-backend` on the main area. Not a user setting.
 */
export const RENDER_BACKEND_DEBUG_KEY = "sigo:debug:render-backend";

export function renderBackend(): RendererBackendPreference {
  try {
    return localStorage.getItem(RENDER_BACKEND_DEBUG_KEY) === "webgl2" ? "webgl2" : "auto";
  } catch {
    // Storage disabled: default to trying WebGPU first.
    return "auto";
  }
}

interface Pending {
  readonly promise: Promise<CanvasStage | undefined>;
  resolve(stage: CanvasStage | undefined): void;
}

const pending = new WeakMap<Element, Pending>();

/** Promise constructor synchronously replaces this with the real resolve; placeholder until then. */
function unresolved(_stage: CanvasStage | undefined) {}
const stages = new WeakMap<Element, CanvasStage>();

function slot(element: Element): Pending {
  let entry = pending.get(element);
  if (!entry) {
    let resolve: (stage: CanvasStage | undefined) => void = unresolved;
    const promise = new Promise<CanvasStage | undefined>((settle) => {
      resolve = settle;
    });
    entry = { promise, resolve };
    pending.set(element, entry);
  }
  return entry;
}

/** Maximum time to wait if the stage is not ready yet: after this, the Pane treats the renderer as unavailable instead of hanging. */
const STAGE_WAIT_MS = 3000;

/** Single-canvas stage for the Pane's main area (or standalone terminal page); undefined if outside a stage or not ready. */
export async function canvasStageFor(element: Element): Promise<CanvasStage | undefined> {
  const host = element.closest(".workspace-stage");
  if (!host) return undefined;
  const ready = stages.get(host);
  if (ready) return ready;
  let timer: number | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = window.setTimeout(resolve, STAGE_WAIT_MS);
  });
  const stage = await Promise.race([slot(host).promise, timeout]);
  window.clearTimeout(timer);
  return stage;
}

/**
 * Creates a single-canvas stage on the main area element and disposes it on close, element change, or unmount.
 * The main area mounts only when a Space appears; passing the element via callback-ref state ensures the effect reruns on mount.
 * Hidden workspace layers pass `active = false` so the surface starts parked on 1x1 without ever allocating a full-size swapchain (SIGO-462).
 */
export function useCanvasStage(
  host: HTMLDivElement | null,
  active = true,
): CanvasStage | undefined {
  const [stage, setStage] = useState<CanvasStage>();
  const readInitialActive = useEffectEvent(() => active);
  const shellMotion = useShellMotionController();
  useLayoutEffect(() => {
    if (!host) return;
    const renderer = createTerminalRendererHost({ backend: renderBackend() });
    const created = new CanvasStage(host, renderer.createSurface(), {
      active: readInitialActive(),
    });
    stages.set(host, created);
    slot(host).resolve(created);
    void renderer.backend.then((backend) => {
      if (backend && stages.get(host) === created) host.dataset.canvasBackend = backend;
    });
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect, react/set-state-in-effect -- stage depends on the committed host element and external renderer host, so it must be created inside the effect before handing it to render
    setStage(created);
    return () => {
      stages.delete(host);
      pending.delete(host);
      delete host.dataset.canvasBackend;
      created.dispose();
      renderer.dispose();
      setStage(undefined);
    };
  }, [host]);
  useLayoutEffect(() => {
    stage?.setActive(active);
  }, [stage, active]);
  useLayoutEffect(() => {
    if (!stage || !shellMotion) return;
    return shellMotion.registerStage(stage);
  }, [stage, shellMotion]);
  return stage;
}

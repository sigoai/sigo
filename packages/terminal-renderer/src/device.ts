// Renderer backend selection: one WebGPU device per page (shared across all single surfaces); falls back to WebGL2 when no adapter is available (or forced by host).
// GL context is tied to the canvas: single surface (SIGO-286/292) uses one GL context per canvas, hosting all main-area panes and shared atlases.
// The renderer module is a page singleton (main-thread commit, ADR-0028) shared across hosts: backends are selected per host (init carries host ID), and surfaces are created with their host's chosen backend.
import init, {
  chromeTextMetrics,
  chromeTextWidth,
  setChromeFallbackFamily,
  WebDevice,
  WebSurface,
} from "#wasm";

import type { ChromeTextEngine } from "./chrome-paint.ts";
import type { RendererBackend, RendererBackendPreference } from "./contract.ts";
import { messageOf } from "./state.ts";

let loaded: Promise<unknown> | undefined;
/** Renderer wasm linear memory (for the pool's memory diagnostics, ADR-0049 decision 3). */
let wasmMemory: WebAssembly.Memory | undefined;

function loadWasm(): Promise<unknown> {
  loaded ??= init().then((exports) => {
    const memory = (exports as { memory?: unknown } | undefined)?.memory;
    if (memory instanceof WebAssembly.Memory) wasmMemory = memory;
    wasmReady = true;
    return exports;
  });
  return loaded;
}

let wasmReady = false;

/** The renderer's UI text engine (title bar measurement, SIGO-529); undefined before the module loads. */
export function chromeTextEngine(): ChromeTextEngine | undefined {
  if (!wasmReady) return undefined;
  return {
    width: chromeTextWidth,
    metrics(size) {
      const [ascent = 0, descent = 0] = chromeTextMetrics(size);
      return { ascent, descent };
    },
    setFallbackFamily: setChromeFallbackFamily,
  };
}

/** Current renderer wasm linear memory size in bytes (never shrinks); undefined before the module loads. */
export function wasmMemoryBytes(): number | undefined {
  return wasmMemory?.buffer.byteLength;
}
/** Shared WebGPU device: created when the first host not forcing WebGL2 selects a backend; rejects if no adapter (later hosts fall back directly). */
let webgpu: Promise<WebDevice> | undefined;
/** Synchronous reference to the resolved shared WebGPU device (used for batch submission and sync error checks). */
let resolvedWebgpu: WebDevice | undefined;

function webgpuDevice(): Promise<WebDevice> {
  webgpu ??= (async () => {
    await loadWasm();
    const device = await WebDevice.create();
    await probePresent(device);
    resolvedWebgpu = device;
    return device;
  })();
  return webgpu;
}

/**
 * Obtaining a device does not guarantee it can present to a canvas: on Linux without a GPU, Chromium's SwiftShader fallback adapter loses the device
 * on the first canvas submission (onSubmittedWorkDone rejects with "A valid external Instance reference no longer exists"), causing every subsequent frame
 * to hang waiting for the GPU. Probe by rendering and awaiting one frame on a 1x1 canvas during backend selection; if presenting fails, treat WebGPU as unavailable (caller falls back to WebGL2).
 */
async function probePresent(device: WebDevice) {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const surface = device.surface(canvas);
  try {
    if (surface.begin()) surface.finish();
    await device.gpuIdle();
  } catch (error) {
    throw new Error(`WebGPU 画不上画布：${messageOf(error)}`, { cause: error });
  } finally {
    surface.free();
  }
  const error = device.takeError();
  if (error) throw new Error(`WebGPU 画不上画布：${error}`);
}

/**
 * WebGL2 availability: check only whether the API exists without acquiring a context (SIGO-292). Acquiring a 1x1 probe context would create an extra GL context
 * outside the single surface; if the API exists but context creation fails (e.g., GPU blocklisted), surface creation will fail and panes still fall back as renderer-unavailable.
 */
function webgl2Available() {
  return typeof WebGL2RenderingContext !== "undefined";
}

/** Select backend based on host preference (init message): try WebGPU first (unless forced WebGL2), fall back to WebGL2 if no adapter; reject if neither works. */
export async function chooseBackend(
  preference: RendererBackendPreference,
): Promise<RendererBackend> {
  await loadWasm();
  if (preference === "auto") {
    try {
      await webgpuDevice();
      return "webgpu";
    } catch (error) {
      console.warn(`渲染器拿不到 WebGPU，回退 WebGL2：${messageOf(error)}`);
    }
  }
  if (!webgl2Available()) throw new Error("没有 WebGPU，也没有 WebGL2");
  return "webgl2";
}

/** Shared WebGPU device already created (or being created); undefined if none. */
export function sharedDevice(): Promise<WebDevice> | undefined {
  return webgpu;
}

/** Synchronous reference to the resolved shared WebGPU device; undefined if not ready or using WebGL2. */
export function resolvedSharedDevice(): WebDevice | undefined {
  return resolvedWebgpu;
}

/** Single surface (SIGO-286): opened on the shared device for WebGPU; for WebGL2, creates one GL device on this canvas shared by all panes. */
export async function createSurface(
  canvas: HTMLCanvasElement,
  backend: RendererBackend,
): Promise<WebSurface> {
  if (backend === "webgpu") return (await webgpuDevice()).surface(canvas);
  await loadWasm();
  return WebSurface.createWebgl2(canvas);
}

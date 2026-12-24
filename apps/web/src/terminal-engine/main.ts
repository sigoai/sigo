import { loadBindings, preferredBackend } from "@sigo/terminal-engine/bindings";
import type { ScreenUpdate } from "@sigo/terminal-engine/parser";

import { COLS, ROWS } from "./content.ts";

import "@fontsource-variable/jetbrains-mono";

// `?backend=webgpu|webgl2` forces a backend; without it the page uses the preferred one.

function find<Tag extends keyof HTMLElementTagNameMap>(tag: Tag): HTMLElementTagNameMap[Tag] {
  const element = document.querySelector(tag);
  if (!element) throw new Error(`The page has no ${tag} element.`);
  return element;
}

function named(name: string): HTMLButtonElement {
  const element = document.querySelector<HTMLButtonElement>(`button[name="${name}"]`);
  if (!element) throw new Error(`The page has no ${name} button.`);
  return element;
}

const status = find("p");
const canvas = find("canvas");

function parse(): Promise<ScreenUpdate> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./parser.worker.ts", import.meta.url), { type: "module" });
    worker.addEventListener("message", ({ data }: MessageEvent<ScreenUpdate>) => {
      resolve(data);
      worker.terminate();
    });
    worker.addEventListener("error", (event) => reject(new Error(event.message)));
  });
}

async function draw(canvas: HTMLCanvasElement) {
  const requested = new URLSearchParams(location.search).get("backend");
  const backend =
    requested === "webgpu" || requested === "webgl2" ? requested : await preferredBackend();
  if (!backend) throw new Error("This browser has neither WebGPU nor WebGL2.");
  const [{ TerminalRenderer }, screen] = await Promise.all([
    loadBindings(),
    parse(),
    document.fonts.load("16px 'JetBrains Mono Variable'"),
  ]);
  const renderer = await TerminalRenderer.create(
    canvas,
    backend,
    "'JetBrains Mono Variable', monospace",
    16,
    devicePixelRatio,
  );
  const width = Math.ceil(renderer.cellWidth * COLS);
  const height = Math.ceil(renderer.cellHeight * ROWS);
  renderer.resize(width, height);
  canvas.style.width = `${width / devicePixelRatio}px`;
  canvas.style.height = `${height / devicePixelRatio}px`;
  renderer.applyScreen(screen.info, screen.rows, screen.cells, screen.extras);
  if (!renderer.draw()) throw new Error("The canvas had no texture.");
  canvas.dataset.cell = `${renderer.cellWidth}x${renderer.cellHeight}`;
  return { backend, renderer };
}

/** More panes than a browser keeps WebGL2 contexts for. */
const PANES = 24;

function report(run: () => Promise<string>): () => void {
  return () => {
    run().then(
      (text) => {
        status.textContent = text;
      },
      (error: unknown) => {
        status.textContent = String(error);
      },
    );
  };
}

/** Held, because a renderer that is garbage collected is freed and takes its canvas with it. */
let shown: Awaited<ReturnType<typeof draw>> | undefined;

named("open").addEventListener(
  "click",
  report(async () => {
    shown = await draw(canvas);
    return `Drawn with ${shown.backend}`;
  }),
);

// One pane stays open while many others open and close beside it.
named("many").addEventListener(
  "click",
  report(async () => {
    const kept = await draw(canvas);
    for (let pane = 0; pane < PANES; pane += 1) {
      const { renderer } = await draw(document.createElement("canvas"));
      renderer.free();
    }
    kept.renderer.setFocused(true);
    if (!kept.renderer.draw()) throw new Error("The pane that stayed open cannot draw.");
    return `Closed ${PANES} panes`;
  }),
);

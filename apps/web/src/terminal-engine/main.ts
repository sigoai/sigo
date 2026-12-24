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

const button = find("button");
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

async function open(): Promise<string> {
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
  return `Drawn with ${backend}`;
}

button.addEventListener("click", () => {
  open().then(
    (text) => {
      status.textContent = text;
    },
    (error: unknown) => {
      status.textContent = String(error);
    },
  );
});

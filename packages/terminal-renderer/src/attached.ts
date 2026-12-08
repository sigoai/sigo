// DOM element -> pane renderer drawn inside it: dev instrumentation and acceptance tests locate a pane by element to read screen text.
import type { TerminalRenderer } from "./client-types.ts";
import type { RendererEvent } from "./contract.ts";

/** Container -> renderer drawn inside it (dev instrumentation locates a pane by DOM element). */
const attached = new WeakMap<Element, TerminalRenderer>();

/**
 * Reads screen text drawn by a terminal view: `element` is the pane placeholder canvas or its enclosing container. Returns undefined if it is not a new-renderer pane.
 * Persistent dev instrumentation (exposed on window by the workbench): acceptance tests read screen content without intercepting 2D canvas fillText.
 */
export function readTerminalRendererText(element: Element): Promise<string | undefined> {
  const renderer = rendererFor(element);
  return renderer ? renderer.readText() : Promise.resolve(undefined);
}

function rendererFor(element: Element) {
  return attached.get(element) ?? (element.parentElement && attached.get(element.parentElement));
}

/** Observe submitted pane text for dev tools. The renderer does not extract text without a listener. */
export function observeTerminalRendererText(
  element: Element,
  observer: (text: string) => void,
): (() => void) | undefined {
  return rendererFor(element)?.observePresented((_frame, read) => observer(read()));
}

/** Registers the renderer on its container (called when a single-canvas pane attaches, SIGO-286). */
export function registerAttached(element: Element, renderer: TerminalRenderer): void {
  attached.set(element, renderer);
}

/** Host-registered callback sink for a pane. */
export interface PaneSink {
  onEvent(event: RendererEvent): void;
}

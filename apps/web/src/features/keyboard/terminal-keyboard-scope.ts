// Terminal keyboard scope: terminal views register their true composition/focus state here so the global
// capture layer and terminal focus actions agree on IME composition and ownership.

interface TerminalKeyboardState {
  isComposing(): boolean;
  hasFocus?: () => boolean;
  forwardCopy?: (event: KeyboardEvent) => boolean;
}

const terminalCompositions = new WeakMap<EventTarget, TerminalKeyboardState>();

export function registerTerminalComposition(
  viewport: HTMLElement,
  isComposing: () => boolean,
  hasFocus?: () => boolean,
  forwardCopy?: (event: KeyboardEvent) => boolean,
) {
  terminalCompositions.set(viewport, {
    isComposing,
    ...(hasFocus && { hasFocus }),
    ...(forwardCopy && { forwardCopy }),
  });
  return () => {
    terminalCompositions.delete(viewport);
  };
}

export function terminalKeyboardState(element: Element | null): TerminalKeyboardState | undefined {
  for (let parent = element; parent; parent = parent.parentElement) {
    const state = terminalCompositions.get(parent);
    if (state) return state;
  }
}

export function isComposingKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

export function hasTerminalComposition(target: EventTarget | null): boolean {
  return target !== null && terminalCompositions.has(target);
}

export function terminalCompositionState(target: EventTarget): TerminalKeyboardState | undefined {
  return terminalCompositions.get(target);
}

export function isTerminalInput(element: Element | null): boolean {
  if (!element || element.closest("[inert], [hidden]")) return false;
  return (
    terminalKeyboardState(element)?.hasFocus?.() ??
    element.closest("[data-terminal-input-active]") !== null
  );
}

export function isTerminalOutput(element: Element): boolean {
  return (
    element === document.activeElement &&
    terminalCompositions.get(element)?.hasFocus !== undefined &&
    element.closest("[inert], [hidden]") === null
  );
}

export function terminalIsComposing(): boolean {
  return terminalKeyboardState(document.activeElement)?.isComposing() ?? false;
}

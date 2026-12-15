import { createStore, type StoreApi } from "@sigo/state";
import type { TerminalReference } from "@sigo/terminals/contract";
import { createContext, use } from "react";

import { afterPaint } from "./after-paint.ts";
import { withPassiveFocus } from "./local-vt/local-vt-link.ts";
import { spaceLink, workbenchLink } from "./workbench-links.ts";
import { WorkbenchSelection, type PresentResult } from "./workbench-selection.ts";
import type { WorkbenchNavigationState } from "./workbench-stores.tsx";

export interface WindowWorkbenchTarget {
  kind: "workbench";
  environmentId: string;
  coreId: string;
  spaceId: string;
  tabId?: string;
  paneId?: string;
}
/** Workbench with no Spaces yet: hand off without mounting panes, committing only the URL and empty state. */
export interface WindowEmptyTarget {
  kind: "empty";
  environmentId: string;
  coreId: string;
}

export type WindowSceneTarget = WindowWorkbenchTarget | WindowEmptyTarget;
export type WindowSceneChoice =
  | WindowSceneTarget
  | { kind: "terminal"; reference: TerminalReference };

export function sceneLink(target: WindowSceneTarget) {
  if (target.kind === "empty") return workbenchLink(target.environmentId);
  return {
    ...spaceLink(target.environmentId, target.coreId, target.spaceId),
    ...(target.tabId && { state: { tabId: target.tabId } }),
  };
}

export function sameTarget(a: WindowSceneTarget, b: WindowSceneTarget) {
  if (a.kind === "empty")
    return b.kind === "empty" && a.environmentId === b.environmentId && a.coreId === b.coreId;
  return (
    a.kind === "workbench" &&
    b.kind === "workbench" &&
    a.environmentId === b.environmentId &&
    a.coreId === b.coreId &&
    a.spaceId === b.spaceId &&
    a.tabId === b.tabId &&
    a.paneId === b.paneId
  );
}

export class WindowSceneResolutionError extends Error {}

export interface WindowSceneIntent {
  focus?: "output";
  /** Entry clicked by the user, known before resolution; entries switch visual highlight immediately from this (see `pending-choice.ts`). */
  choice?: WindowSceneChoice;
  resolve(signal: AbortSignal, retry: boolean): Promise<WindowSceneTarget> | WindowSceneTarget;
  revalidate?(target: WindowSceneTarget, signal: AbortSignal): WindowSceneTarget;
  restoreAddress?(): void;
  /** Accept an overlay in the displayed workbench without changing the displayed scene or updating history. */
  openInPlace?(target: WindowSceneTarget): boolean;
  navigate(target: WindowSceneTarget, isLatest: () => boolean): Promise<void>;
}

export interface WindowSceneRequest {
  intent: WindowSceneIntent;
  signal: AbortSignal;
  target?: WindowSceneTarget;
  /** A workbench awaits its remote first screen and resumes the request when ready. */
  waiting?: boolean;
}

export interface WindowSceneState {
  request?: WindowSceneRequest;
  /** `holding`: local redraw wait (<= 150 ms); entries, view, and URL stay put (switching in one frame after redraw) without blocking input. */
  phase: "idle" | "holding" | "opening" | "failed";
  error?: string;
}

/** Maximum animation frames to wait for a focused pane to mount. */
const TERMINAL_FOCUS_FRAMES = 120;

/**
 * Window-level open-scene handoff (ADR-0028). All terminals stay mounted locally, so opening takes one of three paths:
 * - Workbench target: present in place via the target workbench (selection store + canvas), then update the URL after paint;
 * - Workbench not mounted yet (another computer or new core) or layout unloaded: stay in "opening" and retry via `offer` once ready;
 * - Empty workbench: navigate directly and let the router render.
 * When a remote terminal's first screen has not arrived, the workbench returns `"waiting"`: keep the previous main view and reopen when ready (the only wait in the system).
 */
export class WindowSceneHandoff {
  #controller: AbortController | undefined;
  #accepted: ((opened: boolean) => void) | undefined;
  /** Most recently completed target (in-place presentation skips notifications and records this for reselection and history comparison). */
  #displayed: WindowSceneTarget | undefined;
  /** Selection state and in-place presentation registry (SIGO-290). */
  readonly selection: WorkbenchSelection;
  readonly store: StoreApi<WorkbenchNavigationState>;
  readonly #root: () => HTMLElement | undefined;
  /** Intent generation: deferred URL update after in-place presentation runs only if this is still the latest intent. */
  #presentation = 0;
  /** Focus element when this intent started (clicked entry or active terminal): used on failure to check whether the user has moved focus away. */
  #opener: Element | null = null;

  constructor(
    store = createStore<WorkbenchNavigationState>(() => ({
      scene: { phase: "idle" },
      choice: undefined,
      focusedTerminal: undefined,
      focusRequest: undefined,
    })),
    root: () => HTMLElement | undefined = () => undefined,
  ) {
    this.store = store;
    this.#root = root;
    this.selection = new WorkbenchSelection(store);
  }

  get #state() {
    return this.store.getState().scene;
  }

  snapshot = () => this.#state;
  subscribe = (listener: () => void) =>
    this.store.subscribe((next, previous) => {
      if (next.scene !== previous.scene) listener();
    });

  #set(scene: WindowSceneState) {
    this.store.setState({ scene });
  }

  displayed(): WindowSceneTarget | undefined {
    return this.#displayed;
  }

  reset() {
    this.cancel();
    this.#displayed = undefined;
    this.#opener = null;
  }

  cancel = () => {
    this.#presentation += 1;
    this.#accepted?.(false);
    this.#accepted = undefined;
    this.#controller?.abort();
    this.#controller = undefined;
    if (this.#state.phase !== "idle") this.#set({ phase: "idle" });
  };

  open(intent: WindowSceneIntent): Promise<boolean> {
    const retry = this.#state.phase === "failed" && this.#state.request?.intent === intent;
    this.#opener = typeof document === "undefined" ? null : document.activeElement;
    // A newer intent invalidates any pending URL update from an earlier in-place presentation.
    this.#presentation += 1;
    this.#accepted?.(false);
    this.#controller?.abort();
    this.#controller = new AbortController();
    const request: WindowSceneRequest = { intent, signal: this.#controller.signal };
    const accepted = new Promise<boolean>((resolve) => {
      this.#accepted = resolve;
    });
    let resolved: Promise<WindowSceneTarget> | WindowSceneTarget;
    try {
      resolved = intent.resolve(request.signal, retry);
    } catch (error) {
      // Synchronous resolution threw: use the same error message as the async rejection branch below.
      this.#set({ phase: "opening", request });
      this.#failResolution(request, error);
      return accepted;
    }
    if (resolved instanceof Promise) {
      this.#set({ phase: "opening", request });
      void resolved.then(
        (target) => {
          if (!this.isCurrent(request)) return;
          this.#advance({ ...request, target });
          this.#watch(this.#state.request);
        },
        (error: unknown) => this.#failResolution(request, error),
      );
    } else {
      // Try presenting synchronously resolvable targets in place first to avoid handoff notifications on the click frame.
      this.#advance({ ...request, target: resolved });
      this.#watch(this.#state.request);
    }
    return accepted;
  }

  #failResolution(request: WindowSceneRequest, error: unknown) {
    this.fail(
      request,
      error instanceof WindowSceneResolutionError
        ? error.message
        : "Could not read target layout. Please try again.",
    );
  }

  /** Revalidate frame-by-frame while preparing: if layout changed (terminal moved or deleted), retry with the updated target. */
  #watch(request: WindowSceneRequest | undefined) {
    if (!request?.target || !request.intent.revalidate) return;
    const check = () => {
      const current = this.#state.request;
      if (
        current?.signal !== request.signal ||
        request.signal.aborted ||
        this.#state.phase !== "opening" ||
        !current.target
      )
        return;
      let next: WindowSceneTarget;
      try {
        next = request.intent.revalidate!(current.target, request.signal);
      } catch {
        this.fail(current, "Could not verify target layout. Please try again.");
        return;
      }
      if (!sameTarget(current.target, next)) this.#advance({ ...current, target: next });
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }

  /** Advance once for the target: present in place, wait for workbench mount, or navigate directly. */
  #advance(request: WindowSceneRequest & { target: WindowSceneTarget }) {
    const { target } = request;
    if (request.intent.openInPlace?.(target)) {
      this.#accepted?.(true);
      this.#accepted = undefined;
      this.#controller = undefined;
      if (this.#state.phase !== "idle") this.#set({ phase: "idle" });
      return;
    }
    if (target.kind !== "workbench") {
      this.#commitAddress({ ...request, target });
      return;
    }
    const result = this.selection.present(target, request.intent.focus, request.signal);
    this.#settle(request, result);
  }

  #settle(request: WindowSceneRequest, result: PresentResult) {
    if (typeof result === "object" && "failure" in result) {
      if (this.#state.request !== request) this.#set({ phase: "opening", request });
      this.fail(request, result.failure);
      return;
    }
    if (result === "holding") {
      // Local redraw hold (<= 150 ms): keep view, selection, URL, and entry highlights unchanged without blocking input (sidebar and main area switch in one frame);
      // the workbench reopens itself once the redraw finishes.
      this.#accepted?.(false);
      this.#accepted = undefined;
      this.#set({ phase: "holding", request });
      return;
    }
    if (result === "waiting" || result === "pending") {
      this.#set({
        phase: "opening",
        request: result === "waiting" ? { ...request, waiting: true } : request,
      });
      return;
    }
    this.#presented(result, request.intent);
  }

  /** Workbench has already switched view and selection: clear opening state and update the URL after this frame paints. */
  #presented(shown: WindowWorkbenchTarget, intent: WindowSceneIntent) {
    this.#accepted?.(true);
    this.#accepted = undefined;
    this.#controller = undefined;
    this.#displayed = shown;
    if (this.#state.phase !== "idle") this.#set({ phase: "idle" });
    const presentation = this.#presentation;
    this.selection.track(
      new Promise<void>((resolve) => afterPaint(resolve)).then(() => {
        if (presentation !== this.#presentation) return;
        return intent.navigate(shown, () => presentation === this.#presentation);
      }),
    );
  }

  /** Empty workbench: update the URL so the router displays its empty state. */
  #commitAddress(request: WindowSceneRequest & { target: WindowEmptyTarget }) {
    if (this.#state.request !== request) this.#set({ phase: "opening", request });
    const { target, intent } = request;
    void intent
      .navigate(target, () => this.isCurrent(request))
      .then(
        () => {
          if (!this.isCurrent(request)) return;
          // URL now matches the empty workbench: yield workbench in-place selection to the URL.
          this.selection.clear();
          this.#displayed = target;
          this.#accepted?.(true);
          this.#accepted = undefined;
          this.#controller = undefined;
          this.#set({ phase: "idle" });
        },
        () => this.fail(request, "Could not update workbench URL. Please try again."),
      );
  }

  /** Called when a workbench finishes a remote first-screen wait (`waiting`) or local redraw hold (`holding`): re-present the original intent so its `navigate` / `onOpen` callbacks run. */
  resume(environmentId: string, coreId: string) {
    const { phase, request } = this.#state;
    const target = request?.target;
    if (
      (phase !== "opening" && phase !== "holding") ||
      !request ||
      request.signal.aborted ||
      target?.kind !== "workbench" ||
      target.environmentId !== environmentId ||
      target.coreId !== coreId
    )
      return;
    this.#revalidateAndAdvance({ ...request, target });
  }

  /** Called when a workbench mounts, loads layout, or recovers: retry any open intent still waiting on this workbench. */
  offer(environmentId: string, coreId: string) {
    const { phase, request } = this.#state;
    const target = request?.target;
    if (
      phase !== "opening" ||
      !request ||
      request.waiting ||
      request.signal.aborted ||
      target?.kind !== "workbench" ||
      target.environmentId !== environmentId ||
      target.coreId !== coreId
    )
      return;
    this.#revalidateAndAdvance({ ...request, target });
  }

  #revalidateAndAdvance(request: WindowSceneRequest & { target: WindowSceneTarget }) {
    try {
      const target = request.intent.revalidate?.(request.target, request.signal) ?? request.target;
      this.#advance({ ...request, target });
    } catch (error) {
      this.#failResolution(request, error);
    }
  }

  blocksInput() {
    return this.#state.phase === "opening";
  }

  isCurrent(request: Pick<WindowSceneRequest, "signal">) {
    return this.#state.request?.signal === request.signal && !request.signal.aborted;
  }

  fail(request: Pick<WindowSceneRequest, "signal">, error: string) {
    if (!this.isCurrent(request)) return;
    this.#controller?.abort();
    this.#accepted?.(false);
    this.#accepted = undefined;
    this.#set({ ...this.#state, phase: "failed", error });
    this.#state.request?.intent.restoreAddress?.();
    this.#returnFocus();
  }

  /**
   * Open failed: stay on the source scene and return focus to its focused pane (keeping input active if it was active).
   * Failing after entering "opening" already restores focus when the source scene transitions back to active; this covers
   * immediate failure (target computer offline or revoked) so both paths match. Do not steal focus if the user already moved
   * it elsewhere (neither on body nor on the element that initiated the open).
   */
  #returnFocus() {
    if (typeof document === "undefined") return;
    const opener = this.#opener;
    const presentation = this.#presentation;
    requestAnimationFrame(() => {
      if (presentation !== this.#presentation) return;
      const shown = this.#root()?.querySelector('.window-scene-slot[data-scene-role="active"]');
      const active = document.activeElement;
      if (!shown) return;
      if (active && active !== opener && active !== document.body) return;
      focusScene(shown);
    });
  }
}

/**
 * Focus the target scene's focused pane after paint. If the pane is not mounted yet (newly created terminal or
 * newly foregrounded computer), retry frame-by-frame up to `TERMINAL_FOCUS_FRAMES` frames; stop if the user
 * moves focus elsewhere (neither body nor the opener element).
 */
export function focusWhenReady(
  find: () => Element | null,
  focus: WindowSceneIntent["focus"],
  options?: { readonly passive?: boolean },
) {
  const opener = document.activeElement;
  let frames = 0;
  const attempt = () => {
    const panel = find();
    const active = document.activeElement;
    const pane = panel && sceneFocusedPane(panel);
    const viewport = (pane ?? panel)?.querySelector<HTMLElement>(".terminal-viewport");
    const target = viewport ?? pane;
    // A follow-up may finish the handoff from the output region while it still holds focus.
    if (active && active !== opener && active !== document.body && active !== target) return;
    if (panel && target && target.clientWidth > 0) {
      focusScene(panel, focus, options);
      // Input box stays disabled until the terminal connects: land on output first, then move into input once ready.
      const landed = document.activeElement;
      if (
        landed &&
        target.contains(landed) &&
        (!viewport || focus === "output" || landed.matches("textarea"))
      )
        return;
    }
    frames += 1;
    if (frames < TERMINAL_FOCUS_FRAMES) requestAnimationFrame(attempt);
  };
  attempt();
}

function sceneFocusedPane(panel: Element) {
  return panel.querySelector('[data-focused="true"]')?.closest<HTMLElement>("[data-layout-pane]");
}

/** Move focus to the scene's focused pane (input box by default, or output region when `focus: "output"`). Do not steal focus from overlays or form fields. */
export function focusScene(
  panel: Element,
  focus?: WindowSceneIntent["focus"],
  options?: { readonly passive?: boolean },
) {
  const active = document.activeElement;
  if (
    active?.closest('[role="menu"], [role="listbox"]') ||
    (active?.matches('input, textarea, [contenteditable="true"]') &&
      !active.closest(".terminal-viewport"))
  )
    return;
  if (
    document.querySelector(
      ':modal, [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]',
    )
  )
    return;
  const pane = sceneFocusedPane(panel);
  const viewport = (pane ?? panel).querySelector<HTMLElement>(".terminal-viewport");
  const input =
    focus === "output"
      ? undefined
      : viewport?.querySelector<HTMLElement>("textarea:not(:disabled, [inert])");
  const target = input ?? viewport ?? pane;
  if (!target) return;
  if (options?.passive) withPassiveFocus(() => target.focus({ preventScroll: true }));
  else target.focus({ preventScroll: true });
}

export const WindowSceneContext = createContext<WindowSceneHandoff | undefined>(undefined);
/**
 * Role of a main-area layer in the window: `active` is currently visible; `source` is the prior view retained while
 * opening elsewhere (no input); `hidden` stays mounted in the background (another computer, another core, or the workbench under a terminal page) without displaying or taking control.
 */
export const WindowSceneRole = createContext<"active" | "source" | "hidden">("active");
export function useWindowScene() {
  const scene = use(WindowSceneContext);
  if (!scene) throw new Error("Workbench window is missing scene handoff.");
  return scene;
}

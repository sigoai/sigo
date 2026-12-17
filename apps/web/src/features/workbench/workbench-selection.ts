// Workbench selection state (ADR-0028, SIGO-290): for local presentation, Space / Tab selection lives in a synchronous store outside React.
// Entry points (sidebar, tab bar, Inbox, command palette, navigation shortcuts, browser back/forward) all go through window handoff `open()`;
// when in-place presentation succeeds, update this store and switch the canvas scene in the same handler, followed by the URL update. Each sidebar row and tab subscribes only to whether it is selected.
import type { StoreApi } from "@sigo/state";

import type { WindowWorkbenchTarget } from "./window-scene.ts";
import type { WorkbenchNavigationState } from "./workbench-stores.tsx";

/** Selection after in-place presentation: computer, core, Space, and Tab (undefined when the Space has no tabs). */
export interface WorkbenchChoice {
  readonly environmentId: string;
  readonly coreId: string;
  readonly spaceId: string;
  readonly tabId: string | undefined;
  /**
   * Terminal that will take focus in the new scene (address on the same computer and core): Inbox rows highlight it on the click frame.
   * Cleared once the workbench registers the focused terminal (`settleFocus`), after which Inbox follows focused terminal state.
   */
  readonly terminal?: string | undefined;
}

/**
 * Result of in-place presentation (ADR-0028):
 * - Target: view and selection switched in this call stack, returning the target with its resolved tab;
 * - `"holding"`: local terminal is redrawing at the new size (<= 150 ms, SIGO-299); view and selection stay put and the workbench reopens once done;
 * - `"waiting"`: remote terminal's first screen has not arrived (the only wait in the system); keep the previous main view and reopen when ready;
 * - `"pending"`: target workbench is not mounted or layout is not loaded yet; retry via `offer` once mounted/loaded;
 * - `{ failure }`: target was deleted or workbench connection dropped; handoff fails with this message.
 */
export type PresentResult =
  | WindowWorkbenchTarget
  | "holding"
  | "waiting"
  | "pending"
  | { readonly failure: string };

/**
 * In-place presentation entry point for one workbench (one core on one computer). `signal` belongs to
 * this open intent: it aborts when the user opens somewhere else (or cancels), allowing a workbench that
 * returned `"waiting"` to drop its wait so a late first screen does not hijack the view.
 */
export type WorkbenchPresenter = (
  target: WindowWorkbenchTarget,
  focus: "output" | undefined,
  signal: AbortSignal,
) => PresentResult;

function presenterKey(environmentId: string, coreId: string) {
  return JSON.stringify([environmentId, coreId]);
}

export class WorkbenchSelection {
  readonly #presenters = new Map<string, WorkbenchPresenter>();
  #navigating = 0;
  #navigationGeneration = 0;
  readonly store: StoreApi<WorkbenchNavigationState>;

  constructor(store: StoreApi<WorkbenchNavigationState>) {
    this.store = store;
  }

  choice = (): WorkbenchChoice | undefined => this.store.getState().choice;

  choose(choice: WorkbenchChoice): void {
    const current = this.choice();
    if (
      current?.environmentId === choice.environmentId &&
      current.coreId === choice.coreId &&
      current.spaceId === choice.spaceId &&
      current.tabId === choice.tabId &&
      current.terminal === choice.terminal
    )
      return;
    this.store.setState({ choice });
  }

  /** Workbench registered the new scene's focused terminal: let Inbox follow focused terminal and clear the click hint. */
  settleFocus(): void {
    const current = this.choice();
    if (!current?.terminal) return;
    const { environmentId, coreId, spaceId, tabId } = current;
    this.store.setState({ choice: { environmentId, coreId, spaceId, tabId } });
  }

  clear(): void {
    if (!this.choice()) return;
    this.store.setState({ choice: undefined });
  }

  /**
   * Register in-place presentation for each mounted workbench (all local cores stay mounted, ADR-0028); returns an unregister callback.
   * Clearing the currently selected workbench resets selection back to URL-driven state.
   */
  register(environmentId: string, coreId: string, presenter: WorkbenchPresenter): () => void {
    const key = presenterKey(environmentId, coreId);
    this.#presenters.set(key, presenter);
    return () => {
      if (this.#presenters.get(key) !== presenter) return;
      this.#presenters.delete(key);
      const choice = this.choice();
      if (choice?.environmentId === environmentId && choice.coreId === coreId) this.clear();
    };
  }

  /** Hand off to the target workbench for in-place presentation; returns `"pending"` if not mounted yet. */
  present(
    target: WindowWorkbenchTarget,
    focus: "output" | undefined,
    signal: AbortSignal,
  ): PresentResult {
    const presenter = this.#presenters.get(presenterKey(target.environmentId, target.coreId));
    return presenter ? presenter(target, focus, signal) : "pending";
  }

  /** URL update after in-place presentation has not settled yet: ignore the stale Space in the URL meanwhile. */
  get navigating(): boolean {
    return this.#navigating > 0;
  }

  track(navigation: Promise<unknown>): void {
    this.#navigating += 1;
    const generation = this.#navigationGeneration;
    const settle = () => {
      if (this.#navigationGeneration === generation) this.#navigating -= 1;
    };
    void navigation.then(settle, settle);
  }

  reset() {
    this.#navigationGeneration += 1;
    this.#navigating = 0;
    this.clear();
  }

  dispose() {
    this.reset();
    this.#presenters.clear();
  }
}

interface SpaceKey {
  readonly environmentId: string;
  readonly coreId: string;
  readonly spaceId: string;
}

/** Whether a Space is selected by in-place presentation; undefined when none exists (caller checks the URL). */
export function choiceSelectsSpace(
  choice: WorkbenchChoice | undefined,
  space: SpaceKey,
): boolean | undefined {
  if (!choice) return undefined;
  return (
    choice.environmentId === space.environmentId &&
    choice.coreId === space.coreId &&
    choice.spaceId === space.spaceId
  );
}

/** Whether a Tab in the same Space is selected by in-place presentation; undefined when no selection exists or it targets another Space. */
export function choiceSelectsTab(
  choice: WorkbenchChoice | undefined,
  space: SpaceKey,
  tabId: string,
): boolean | undefined {
  if (!choiceSelectsSpace(choice, space) || !choice?.tabId) return undefined;
  return choice.tabId === tabId;
}

interface TerminalKey {
  readonly environmentId: string;
  readonly coreId: string;
  readonly terminalId: string;
}

/** Whether an Inbox terminal is the one that will take focus after in-place presentation; undefined when no hint exists (caller checks focused terminal). */
export function choiceSelectsTerminal(
  choice: WorkbenchChoice | undefined,
  terminal: TerminalKey,
): boolean | undefined {
  if (!choice?.terminal) return undefined;
  return (
    choice.environmentId === terminal.environmentId &&
    choice.coreId === terminal.coreId &&
    choice.terminal === terminal.terminalId
  );
}

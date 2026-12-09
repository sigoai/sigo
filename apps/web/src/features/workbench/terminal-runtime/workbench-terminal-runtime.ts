// Autonomous terminal runtime of the workbench (ADR-0047 decision 1): terminal mounts follow the layout topology of each core, not the
// React tree. Every live terminal placed in a core's layout keeps one session (data channel mount, screen SAB, takeover state, guarded
// input and paste queues) whether or not its Tab has DOM; the React shell only adopts the sessions of the panes it shows.
// - Sessions open once the core's stage exists, sized from the layout engine's predicted grid (screen SAB sized to fit, not 200x120);
// - finished terminals never open a stream (a terminal that finishes while mounted keeps its session so the last frame stays);
// - relayed Environments use the same runtime and layer the remote mount policy inside each session;
// - recovery after a core or Machine target loss remounts every session of that scope under takeover arbitration.
// React-free and DOM-free: sessions come from an injected factory, so the orchestration is testable in memory.
import type { LayoutNode } from "@sigo/layout/contract";
import { createStore } from "@sigo/state";
import type { TerminalGrid, TerminalReference } from "@sigo/terminals/contract";

import { tabKey, type StagePosition, type TabKey } from "../canvas-stage.ts";
import type {
  GuardedPasteOptions,
  GuardedPasteResult,
  TerminalControlSnapshot,
} from "../terminal-session-types.ts";

/** Layout engine of one core (its canvas stage): lays out background Tabs and predicts pane grids before they mount. */
export interface RuntimeLayout {
  setBackgroundTabs(roots: ReadonlyMap<TabKey, LayoutNode>): void;
  predictGrid(position: StagePosition): TerminalGrid | undefined;
}

export interface RuntimeScopeOptions {
  readonly environmentId: string;
  readonly coreId: string;
  /** Reached through Relay: sessions follow the remote mount policy. */
  readonly relay: boolean;
}

export interface RuntimeTerminalSpec {
  readonly position: StagePosition;
  readonly reference: TerminalReference;
  /** Layout title of the pane (shell cards refine it while mounted). */
  readonly title: string;
  readonly relay: boolean;
  /** Remount after a loss: the first takeover follows arbitration instead of taking control. */
  readonly recovery: boolean;
  /** Grid the layout engine predicts for the pane, used to size the first screen buffer. */
  readonly sizeHint?: TerminalGrid | undefined;
  readonly layout: RuntimeLayout;
}

/** One terminal's mounted session, as the runtime sees it. */
export interface RuntimeSession {
  guardedPaste(text: string, options?: GuardedPasteOptions): Promise<GuardedPasteResult>;
  controlSnapshot?(): TerminalControlSnapshot;
  dispose(): void;
}

export type RuntimeSessionFactory<S extends RuntimeSession = RuntimeSession> = (
  spec: RuntimeTerminalSpec,
) => S;

export type TerminalState = "live" | "finished" | undefined;

export interface RuntimeSpace {
  readonly id: string;
  readonly tabs: readonly { readonly id: string; readonly root: LayoutNode }[];
}

/** A mounted terminal in a pane position; replaced by a new slot when its scope recovers. */
export interface RuntimeSlot<S extends RuntimeSession = RuntimeSession> {
  readonly key: string;
  readonly spec: RuntimeTerminalSpec;
  readonly session: S;
}

/** Terminal panes of a layout tree in depth-first order. */
export function terminalPanes(
  root: LayoutNode,
): { readonly pane: string; readonly address: string; readonly title: string }[] {
  if (root.type === "row" || root.type === "column")
    return (root.children ?? []).flatMap(terminalPanes);
  const address = root.content?.terminal;
  if (root.type !== "block" || typeof address !== "string" || !address) return [];
  return [{ pane: root.id, address, title: root.title || address }];
}

const referenceKey = ({ environmentId, coreId, address }: TerminalReference) =>
  JSON.stringify([environmentId, coreId, address]);

export class RuntimeScope<S extends RuntimeSession = RuntimeSession> {
  readonly options: RuntimeScopeOptions;
  readonly #create: RuntimeSessionFactory<S>;
  readonly #release: (scope: RuntimeScope<S>) => void;
  readonly #slots = new Map<string, RuntimeSlot<S>>();
  /** Revision bumped whenever slots open, are replaced, or close (the shell subscribes to it). */
  readonly changes = createStore(() => ({ revision: 0 }));
  #layout: RuntimeLayout | undefined;
  #spaces: readonly RuntimeSpace[] = [];
  #state: (address: string) => TerminalState = () => undefined;
  #generation = 0;
  #disposed = false;

  constructor(
    options: RuntimeScopeOptions,
    create: RuntimeSessionFactory<S>,
    release: (scope: RuntimeScope<S>) => void,
  ) {
    this.options = options;
    this.#create = create;
    this.#release = release;
  }

  /** The core's stage became available (or went away): sessions open only with a layout to size and draw them. */
  setLayout(layout: RuntimeLayout | undefined): void {
    if (this.#layout === layout) return;
    this.#layout?.setBackgroundTabs(new Map());
    this.#layout = layout;
    if (!layout) this.#clear();
    this.#sync();
  }

  /** Latest layout topology and terminal states of this core. */
  setTopology(spaces: readonly RuntimeSpace[], state: (address: string) => TerminalState): void {
    this.#spaces = spaces;
    this.#state = state;
    this.#sync();
  }

  /** Core or Machine target recovered: remount every session under takeover arbitration. */
  recover(): void {
    this.#generation += 1;
    this.#clear();
    this.#sync();
  }

  slot(position: StagePosition): RuntimeSlot<S> | undefined {
    for (const slot of this.#slots.values())
      if (slot.spec.position.tab === position.tab && slot.spec.position.pane === position.pane)
        return slot;
    return undefined;
  }

  slots(): IterableIterator<RuntimeSlot<S>> {
    return this.#slots.values();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#layout?.setBackgroundTabs(new Map());
    this.#layout = undefined;
    this.#clear();
    this.#release(this);
  }

  #clear() {
    for (const slot of this.#slots.values()) slot.session.dispose();
    const changed = this.#slots.size > 0;
    this.#slots.clear();
    if (changed) this.#notify();
  }

  #sync() {
    const layout = this.#layout;
    if (this.#disposed || !layout) return;
    const roots = new Map<TabKey, LayoutNode>();
    const wanted = new Map<string, RuntimeTerminalSpec>();
    const { environmentId, coreId, relay } = this.options;
    for (const space of this.#spaces)
      for (const tab of space.tabs) {
        const key = tabKey(space.id, tab.id);
        roots.set(key, tab.root);
        for (const { pane, address, title } of terminalPanes(tab.root)) {
          const slotKey = JSON.stringify([space.id, tab.id, pane, address, this.#generation]);
          const state = this.#state(address);
          // A finished terminal never opens a stream; one that finished while mounted keeps its last frame.
          if (state !== "live" && !(state === "finished" && this.#slots.has(slotKey))) continue;
          const position = { tab: key, pane };
          wanted.set(slotKey, {
            position,
            reference: { environmentId, coreId, address },
            title,
            relay,
            recovery: this.#generation > 0,
            layout,
          });
        }
      }
    // Lay out background Tabs first so size hints of new sessions come from current geometry.
    layout.setBackgroundTabs(roots);
    let changed = false;
    for (const [key, slot] of this.#slots) {
      if (wanted.has(key)) continue;
      this.#slots.delete(key);
      slot.session.dispose();
      changed = true;
    }
    for (const [key, spec] of wanted) {
      if (this.#slots.has(key)) continue;
      const sizeHint = layout.predictGrid(spec.position);
      const full = { ...spec, ...(sizeHint && { sizeHint }) };
      this.#slots.set(key, { key, spec: full, session: this.#create(full) });
      changed = true;
    }
    if (changed) this.#notify();
  }

  #notify() {
    this.changes.setState(({ revision }) => ({ revision: revision + 1 }));
  }
}

export class WorkbenchTerminalRuntime<S extends RuntimeSession = RuntimeSession> {
  readonly #create: RuntimeSessionFactory<S>;
  readonly #scopes = new Map<string, RuntimeScope<S>>();

  constructor(create: RuntimeSessionFactory<S>) {
    this.#create = create;
  }

  /** The runtime scope of one core of one Environment (created on first use). */
  scope(options: RuntimeScopeOptions): RuntimeScope<S> {
    const key = JSON.stringify([options.environmentId, options.coreId]);
    const existing = this.#scopes.get(key);
    if (existing && existing.options.relay === options.relay) return existing;
    existing?.dispose();
    const scope = new RuntimeScope(options, this.#create, (gone) => {
      if (this.#scopes.get(key) === gone) this.#scopes.delete(key);
    });
    this.#scopes.set(key, scope);
    return scope;
  }

  /** Every mounted session of the window, shown or not. */
  *slots(): Generator<RuntimeSlot<S>> {
    for (const scope of this.#scopes.values()) yield* scope.slots();
  }

  /** The mounted session of a terminal anywhere in the workbench, whether or not its Tab is shown. */
  find(reference: TerminalReference): RuntimeSlot<S> | undefined {
    const wanted = referenceKey(reference);
    for (const scope of this.#scopes.values())
      for (const slot of scope.slots())
        if (referenceKey(slot.spec.reference) === wanted) return slot;
    return undefined;
  }

  /** Guarded single-line paste into any mounted terminal (Files rail, Peek selection), shown or in a background Tab. */
  guardedPaste(
    reference: TerminalReference,
    text: string,
    options?: GuardedPasteOptions,
  ): Promise<GuardedPasteResult> {
    const slot = this.find(reference);
    if (!slot) return Promise.resolve({ status: "aborted", reason: "unavailable" });
    return slot.session.guardedPaste(text, options);
  }

  dispose(): void {
    for (const scope of this.#scopes.values()) scope.dispose();
  }
}

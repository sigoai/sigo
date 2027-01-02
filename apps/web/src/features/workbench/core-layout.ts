import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { TerminalDirectoryService } from "@sigo/daemon-protocol";
import { applyLayoutEdit, type LayoutReceipt } from "@sigo/layout/client";
import {
  layoutIds,
  layoutIntentSchema,
  type AgentPreset,
  type LayoutIntent,
  type TerminalPlacement,
  type TerminalLaunch,
  type VersionedLayout,
} from "@sigo/layout/contract";
import { createStore, type ManagedStore } from "@sigo/state";
import type {
  ClosedPlace,
  CloseNotice,
  LayoutScene,
  PaneDropTarget,
  SplitSizes,
} from "@sigo/terminal-engine/bindings";

import { CloseHistory } from "./close-history.ts";

// The Spaces of one core as this page edits them. The core owns the layout: every edit is one intent
// that the computer applies, and what comes back is what is shown. The scene (Rust, shared with
// Desktop) holds what belongs to this page only: selection, focus and what can be undone.

/** While it shows, a close can be undone. Its programs end when it goes (decision 0184). */
const CLOSE_NOTICE_MS = 5_000;
/** The result of an undo says what could not be put back, so it stays longer. */
const RESULT_NOTICE_MS = 8_000;
const END_DEADLINE_MS = 10_000;

const closeVariants: ReadonlySet<CloseNotice["variant"]> = new Set(["offer", "several", "space"]);

export interface TabPlace {
  readonly spaceId: string;
  readonly tabId: string;
}

export interface CreatedTab extends TabPlace {
  readonly version: number;
}

export type PaneDirection = "left" | "right" | "up" | "down";

export interface PanePlace extends TabPlace {
  readonly paneId: string;
}

/** Shown names, for the notice of a close. */
export interface ClosedNames {
  readonly space: string;
  /** By terminal id. */
  readonly terminals: Readonly<Record<string, string>>;
}

/** A pane shows in its new tab and could not be closed in the old one. */
export class PaneMoveIncomplete extends Error {
  override readonly name = "PaneMoveIncomplete";
}

/** At least one tab closed before the computer refused or failed to confirm the next one. */
export class SpaceCloseIncomplete extends Error {
  override readonly name = "SpaceCloseIncomplete";
}

export interface CoreLayoutState {
  /** The newest layout, from the computer's stream or from the answer to an edit. */
  readonly layout: VersionedLayout;
  /** The tab in front of each Space that was shown here, by Space id. */
  readonly fronts: Readonly<Record<string, string>>;
  /** The focused pane by tab id. */
  readonly focused: Readonly<Record<string, string>>;
  readonly notice: CloseNotice | undefined;
}

export interface CoreLayoutOptions {
  readonly environmentId: string;
  readonly coreId: string;
  readonly rpc: DaemonRpcClient;
  readonly scene: LayoutScene;
  /** The page lost its access to the computer: nothing is ended or shown any more. */
  readonly signal?: AbortSignal | undefined;
}

export class CoreLayout {
  readonly store: ManagedStore<CoreLayoutState>;
  readonly #options: CoreLayoutOptions;
  readonly #scene: LayoutScene;
  /** Tabs that this page has known, so a link to one it never saw can say so. */
  readonly #known = new Set<string>();
  /** Panes of terminals that the person just created here; each takes the keyboard once. */
  readonly #fresh = new Set<string>();
  /** Edits run one after the other, each on the answer of the one before. */
  #edits: Promise<unknown> = Promise.resolve();
  #layout: VersionedLayout = { version: 0, value: null };
  #timer: ReturnType<typeof setTimeout> | undefined;
  #timed: number | undefined;
  #held = false;
  #undoing = 0;
  readonly #history: CloseHistory;

  constructor(options: CoreLayoutOptions) {
    this.#options = options;
    this.#scene = options.scene;
    this.#history = new CloseHistory(options.scene, (intent) => this.#edit(intent));
    this.store = createStore<CoreLayoutState>(() => ({
      layout: this.#layout,
      fronts: {},
      focused: {},
      notice: undefined,
    }));
    options.signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(this.#timer);
        this.store.setState({ notice: undefined });
      },
      { once: true },
    );
  }

  /** The computer published a layout. An older one than an edit already brought changes nothing. */
  readonly follow = (layout: VersionedLayout): void => {
    if (this.#apply(layout)) this.#publish();
  };

  /** Whether this page ever saw the tab. */
  readonly knew = (tabId: string): boolean => this.#known.has(tabId);

  readonly showTab = ({ spaceId, tabId }: TabPlace): void => {
    if (this.#scene.selectTab(spaceId, tabId)) this.#publish();
  };

  readonly focusPane = (paneId: string): void => {
    if (this.#scene.focusPane(paneId)) this.#publish();
  };

  /** The nearest pane on that side of the focused one, in the tab in front. */
  readonly paneToward = (direction: PaneDirection): string | undefined =>
    this.#scene.paneToward(direction);

  /** True once for the pane of a terminal that the person created on this page. */
  readonly takeFresh = (paneId: string): boolean => this.#fresh.delete(paneId);

  /** Opens a tab in the directory of `terminal`, or a new Space without a `spaceId`. */
  readonly createTab = (
    run: "shell" | AgentPreset | TerminalLaunch,
    at?: { readonly spaceId: string; readonly terminal: string | null },
    name?: string,
  ): Promise<CreatedTab> =>
    this.#create(run, at ? { kind: "tab-current-directory", ...at } : { kind: "space" }, name);

  /** Opens a shell beside a pane, in the directory of its terminal. */
  readonly splitPane = (
    place: PanePlace,
    direction: "right" | "down",
    terminal: string | null,
  ): Promise<TabPlace> =>
    this.#create("shell", { kind: "split-current-directory", ...place, direction, terminal });

  /**
   * Opens a running terminal in a new pane beside `place`, in front and with the keyboard. False when
   * that pane is gone, and then nothing changed.
   */
  readonly placeTerminal = (
    { spaceId, tabId, paneId }: PanePlace,
    terminal: string,
  ): Promise<boolean> =>
    this.#serial(async () => {
      const id = crypto.randomUUID();
      const target = { spaceId, tabId, paneId };
      const intent = { kind: "split-pane", ...target, id, terminal, direction: "right" } as const;
      const receipt = await this.#edit(intent);
      if (receipt.obsolete) return false;
      this.#showFresh({ spaceId, tabId }, receipt.createdPaneId ?? layoutIds({ id }).paneId);
      return true;
    });

  /** A terminal shows over the panes, or none does any more. */
  readonly peek = (terminalId: string | undefined): void => {
    if (terminalId) this.#scene.openPeek(terminalId);
    else this.#scene.closePeek();
  };

  /** Shows a file beside a pane. False when the pane is gone, and then nothing changed. */
  readonly openFile = (place: PanePlace, path: string): Promise<boolean> =>
    this.#serial(async () => {
      const id = crypto.randomUUID();
      const { obsolete, createdPaneId } = await this.#edit({
        kind: "open-file-pane",
        ...place,
        id,
        path,
        direction: "right",
      });
      if (!obsolete) this.#scene.focusPane(createdPaneId ?? layoutIds({ id }).paneId);
      this.#publish();
      return !obsolete;
    });

  readonly resizeSplit = ({ spaceId, tabId }: TabPlace, sizes: SplitSizes): Promise<void> =>
    this.#change({ kind: "resize-split", spaceId, tabId, ...sizes });

  readonly rename = (place: { spaceId: string } | TabPlace | PanePlace, name: string) =>
    this.#change(
      "paneId" in place
        ? { kind: "rename-pane", ...place, name }
        : { kind: "rename", ...place, name },
    );

  readonly moveTab = ({ spaceId, tabId }: TabPlace, index: number): Promise<void> =>
    this.#change({ kind: "move-tab", spaceId, tabId, index });

  /** Moves a pane beside another one of its tab, into its place, or along an edge of the tab. */
  readonly movePane = (place: PanePlace, target: PaneDropTarget): Promise<void> =>
    this.#change({
      kind: "move-pane",
      ...place,
      id: crypto.randomUUID(),
      target: { paneId: target.kind === "outer" ? "root" : target.paneId, zone: target.zone },
    });

  /**
   * Moves a pane into another tab of its Space, or into a new one without a target. Undefined when
   * the pane or the target is gone, and then nothing changed.
   */
  readonly movePaneOut = (
    { spaceId, tabId, paneId }: PanePlace,
    targetTabId?: string,
  ): Promise<TabPlace | undefined> =>
    this.#serial(async () => {
      const id = crypto.randomUUID();
      const move = this.#scene.planPaneMove(id, spaceId, tabId, paneId, targetTabId);
      if (!move) return undefined;
      const [open, ...rest] = move.intents.map((intent) => layoutIntentSchema.parse(intent));
      if (!open || (await this.#edit(open)).obsolete) return undefined;
      try {
        for (const intent of rest) await this.#edit(intent);
      } catch (cause) {
        throw new PaneMoveIncomplete("The pane shows in both tabs.", { cause });
      } finally {
        this.#scene.selectTab(spaceId, move.tabId);
        this.#scene.focusPane(move.paneId);
        this.#publish();
      }
      return { spaceId, tabId: move.tabId };
    });

  /** The terminals that no pane would show any more, so their programs would end. */
  readonly endedByClosing = (place: TabPlace | PanePlace): readonly string[] =>
    this.#capture(place, {})?.terminals ?? [];

  /** Closes a tab, or one pane of it. Its programs run on until the notice goes. */
  readonly close = (place: TabPlace | PanePlace, names: ClosedNames): Promise<void> =>
    this.#serial(async () => {
      const closed = this.#capture(place, names.terminals);
      const receipt = await this.#edit(
        "paneId" in place
          ? { kind: "close-pane", ...place, disposition: "keep" }
          : { kind: "close-tab", ...place, disposition: "keep" },
      );
      if (closed && !receipt.obsolete) this.#scene.recordClosed(closed, place.spaceId, names.space);
      this.#publish();
    });

  /** A removed worktree cannot be restored. End only the tabs that were there when asked. */
  readonly endSpace = (spaceId: string, version: number): Promise<void> =>
    this.#serial(async () => {
      const tabs = this.#layout.value?.spaces.find(({ id }) => id === spaceId)?.tabs ?? [];
      if (version !== this.#layout.version) throw new Error("The Space changed.");
      try {
        for (const { id: tabId } of tabs) {
          const receipt = await this.#edit(
            { kind: "close-tab", spaceId, tabId, disposition: "end" },
            false,
          );
          if (receipt.releaseFailures?.length) throw new Error("A terminal could not be ended.");
          if (receipt.snapshot.version !== this.#layout.version)
            throw new Error("The Space changed.");
        }
      } finally {
        this.#publish();
      }
    });

  /** The front tab closes last, so that undo brings it back first. Keep partial closes undoable. */
  readonly closeSpace = (
    spaceId: string,
    names: ClosedNames,
    agents: string[] = [],
  ): Promise<void> =>
    this.#serial(async () => {
      const space = this.#layout.value?.spaces.find(({ id }) => id === spaceId);
      if (!space) return;
      const front = this.#scene.frontTab(spaceId);
      const tabs = space.tabs.filter(({ id }) => id !== front);
      const active = space.tabs.find(({ id }) => id === front);
      if (active) tabs.push(active);
      const entries: ClosedPlace[] = [];
      try {
        for (const { id: tabId } of tabs) {
          const closed = this.#capture({ spaceId, tabId }, names.terminals);
          if (!closed) continue;
          const receipt = await this.#edit({
            kind: "close-tab",
            spaceId,
            tabId,
            disposition: "keep",
          });
          if (receipt.obsolete) continue;
          entries.push(closed);
        }
      } catch (error) {
        if (entries.length)
          throw new SpaceCloseIncomplete("The Space closed only in part.", { cause: error });
        throw error;
      } finally {
        const stillOpen = this.#layout.value?.spaces.some(({ id }) => id === spaceId) ?? false;
        this.#history.recordSpace(entries, names.space, agents, stillOpen);
        this.#publish();
      }
    });

  /** Opens again what closed last: a tab, a pane, or a whole Space. Resolves with where it is. */
  readonly undo = (): Promise<TabPlace | undefined> => {
    // The programs must not end while their tab is on the way back.
    this.#undoing += 1;
    clearTimeout(this.#timer);
    return this.#serial(async () => {
      try {
        return await this.#history.undo();
      } finally {
        this.#undoing -= 1;
        this.#publish();
        this.#startTimer(this.store.getState().notice);
      }
    });
  };

  /** Keeps the notice while the pointer or the keyboard is on it. */
  readonly holdNotice = (held: boolean): void => {
    this.#held = held;
    this.#startTimer(this.store.getState().notice);
  };

  /** Closed by hand, a notice ends as it does after its time (decision 0223). */
  readonly closeNotice = (): void => {
    const { notice } = this.store.getState();
    // What is being brought back must not end.
    if (notice && this.#undoing === 0) this.#expire(notice.seq);
  };

  #create(
    run: "shell" | AgentPreset | TerminalLaunch,
    placement: TerminalPlacement,
    name?: string,
  ): Promise<CreatedTab> {
    return this.#serial(async () => {
      const id = crypto.randomUUID();
      const receipt = await this.#edit({
        kind: "create-terminal",
        id,
        placement,
        run:
          typeof run !== "string"
            ? run
            : run === "shell"
              ? { kind: "shell" }
              : { kind: "agent-preset", preset: run },
        ...(name && { name }),
        worktree: null,
      });
      const ids = layoutIds({ id });
      const place = {
        spaceId: "spaceId" in placement ? placement.spaceId : ids.spaceId,
        tabId: "tabId" in placement ? placement.tabId : (receipt.createdTabId ?? ids.tabId),
      };
      this.#showFresh(place, receipt.createdPaneId ?? ids.paneId);
      return { ...place, version: receipt.snapshot.version };
    });
  }

  /** Brings a new pane to the front, where it takes the keyboard. */
  #showFresh({ spaceId, tabId }: TabPlace, paneId: string): void {
    this.#fresh.add(paneId);
    this.#scene.selectTab(spaceId, tabId);
    this.#scene.focusPane(paneId);
    this.#publish();
  }

  #capture(
    place: TabPlace | PanePlace,
    titles: Readonly<Record<string, string>>,
  ): ClosedPlace | undefined {
    const { spaceId, tabId } = place;
    const paneId = "paneId" in place ? place.paneId : undefined;
    const id = crypto.randomUUID();
    return this.#scene.captureClose(id, spaceId, tabId, paneId, JSON.stringify(titles));
  }

  #serial<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#edits.then(run);
    this.#edits = result.catch(() => undefined);
    return result;
  }

  #change(intent: LayoutIntent): Promise<void> {
    return this.#serial(async () => {
      await this.#edit(intent);
      this.#publish();
    });
  }

  /** Sends one intent, again on each newer version while other clients change the layout. */
  async #edit(intent: LayoutIntent, retryConflict = true): Promise<LayoutReceipt> {
    const { rpc, coreId } = this.#options;
    const receipt = await applyLayoutEdit(
      rpc,
      { coreId, version: this.#layout.version, intent },
      (snapshot) => {
        this.follow(snapshot);
        if (!retryConflict) throw new Error("The Space changed.");
      },
    );
    this.#apply(receipt.snapshot);
    return receipt;
  }

  /** Takes a layout in; `#publish` shows it. */
  #apply({ version, value }: VersionedLayout): boolean {
    if (!this.#scene.apply(version, value === null ? undefined : JSON.stringify(value)))
      return false;
    for (const space of value?.spaces ?? []) for (const { id } of space.tabs) this.#known.add(id);
    this.#layout = { version, value };
    return true;
  }

  #publish(): void {
    if (this.#options.signal?.aborted) return;
    const fronts: Record<string, string> = {};
    const focused: Record<string, string> = {};
    for (const space of this.#layout.value?.spaces ?? []) {
      const front = this.#scene.frontTab(space.id);
      if (front) fronts[space.id] = front;
      for (const { id } of space.tabs) {
        const pane = this.#scene.focusedPane(id);
        if (pane) focused[id] = pane;
      }
    }
    const { notice } = this.#history;
    // At once: a tab must not leave the layout before another one is in front.
    this.store.setState({ layout: this.#layout, fronts, focused, notice });
    this.#time(notice);
  }

  #time(notice: CloseNotice | undefined): void {
    if (notice?.seq === this.#timed) return;
    this.#timed = notice?.seq;
    // A notice that went away under the pointer never heard it leave.
    this.#held = false;
    this.#startTimer(notice);
  }

  /** Shows a notice for its time; one that was held starts over when it is let go. */
  #startTimer(notice: CloseNotice | undefined): void {
    clearTimeout(this.#timer);
    if (!notice || this.#held || this.#undoing > 0) return;
    const duration = closeVariants.has(notice.variant) ? CLOSE_NOTICE_MS : RESULT_NOTICE_MS;
    this.#timer = setTimeout(() => this.#expire(notice.seq), duration);
  }

  #expire(seq: number): void {
    this.#scene.dismissNotice(seq);
    this.#publish();
    void this.#endPrograms(this.#scene.startEnding());
  }

  /** Ends the programs of what nobody can bring back any more. */
  async #endPrograms(terminals: readonly string[]): Promise<void> {
    const { rpc, environmentId, coreId } = this.#options;
    const ended = await Promise.allSettled(
      terminals.map((terminalId) =>
        rpc.unary(
          TerminalDirectoryService.method.endTerminal,
          { reference: { environmentId, coreId, terminalId } },
          { deadlineMs: END_DEADLINE_MS },
        ),
      ),
    );
    const failed = terminals.filter((_, index) => ended[index]?.status === "rejected");
    if (failed.length === 0) return;
    this.#scene.endingFailed(failed);
    this.#publish();
  }
}

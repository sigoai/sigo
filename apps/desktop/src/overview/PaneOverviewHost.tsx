import { type Accessor, cleanup, computed, effect, signal, untracked } from "nsh";
import { focusedWindow } from "nsh/desktop";
import {
  type LayoutShellSnapshot,
  type PaneOverviewSliceVm,
  type ShortcutsSnapshot,
  SigoLayout,
  SigoProjection,
  SigoShell,
  SigoShortcuts,
  type WebSurfaceSnapshot,
} from "sigo-native";

import { focusTerminal } from "../files/index.ts";
import { searchEverywhereFor } from "../palette/index.ts";
import { registerComponentCommand } from "../shortcuts/index.ts";
import { dialogOverMain } from "../ui/index.ts";
import { stageKind } from "../web-surface/index.ts";
import { giveLetters, type PaneWords } from "./pane-overview-model.ts";
import { createPaneTrail } from "./pane-trail.ts";
import { PaneOverview } from "./PaneOverview.tsx";

export interface PaneOverviewHostProps {
  readonly overview: Accessor<PaneOverviewSliceVm>;
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  /** Another number each time Command was pressed twice. */
  readonly commandTwice?: Accessor<number>;
}

/**
 * What was said last in each pane, by pane id, read once. It can hold a secret, so it belongs to one
 * opening of the overview and goes with it.
 */
function readWords(): Accessor<ReadonlyMap<string, PaneWords>> {
  const words = signal<ReadonlyMap<string, PaneWords>>(new Map());
  const read = async () => {
    const said = await SigoProjection.readPaneWords();
    words.set(
      new Map(
        said.map(({ paneId, asked, branch, lastLine }): [string, PaneWords] => [
          paneId,
          { ...(asked && { asked }), ...(branch && { branch }), ...(lastLine && { lastLine }) },
        ]),
      ),
    );
  };
  read().catch(() => {
    // The cards say less and still lead to their panes.
  });
  return words;
}

function dispatch(intent: Parameters<typeof SigoLayout.dispatch>[0]) {
  return SigoLayout.dispatch(intent).catch(() => {
    // Non-fatal when the core is disconnected: the window says so itself.
  });
}

/** Opens and closes the Pane overview, and does what is chosen in it (decision 0266). */
export function PaneOverviewHost(props: PaneOverviewHostProps) {
  const open = signal(false);
  /** Counts up each time the overview is to have the keyboard back. */
  const keyboard = signal(0);
  const takeKeyboard = () => keyboard.set(untracked(keyboard) + 1);

  const trail = createPaneTrail(() => props.layout().focusedPaneId);
  const lettersOfSpace = new Map<string, ReadonlyMap<string, string>>();
  const letters = computed(() => {
    const { environmentId, spaceId, panes } = props.overview();
    const space = `${environmentId}/${spaceId}`;
    const given = giveLetters(
      lettersOfSpace.get(space) ?? new Map(),
      panes.map(({ paneId }) => paneId),
    );
    lettersOfSpace.set(space, given);
    return given;
  });

  const paletteOpen = computed(() => props.shortcuts().palette.open);
  /** Something else has the window, so the overview neither opens over it nor stays under it. */
  const taken = computed(
    () =>
      stageKind(props.webSurface?.()) !== "workbench" ||
      props.shortcuts().dialogs.settingsOpen ||
      props.shortcuts().dialogs.newTerminalDialogOpen ||
      props.webSurface?.().dialog === true ||
      props.overview().panes.length === 0,
  );

  const show = () => {
    const front = focusedWindow();
    if (taken() || dialogOverMain() || (front && front.id !== "main")) return;
    open.set(true);
    takeKeyboard();
  };
  const leave = () => {
    if (!open()) return;
    open.set(false);
    focusTerminal(props.layout());
  };

  cleanup(
    registerComponentCommand("show-all-panes", () => {
      if (open()) {
        leave();
        return true;
      }
      // The command can come from the palette, which then goes.
      if (paletteOpen()) void SigoShortcuts.closePalette();
      show();
      return true;
    }),
  );

  let pressed = untracked(() => props.commandTwice?.() ?? 0);
  effect(() => {
    const now = props.commandTwice?.() ?? 0;
    if (now === pressed) return;
    pressed = now;
    untracked(() => {
      if (props.shortcuts().preferences.doubleCommand === false || paletteOpen()) return;
      if (open()) leave();
      else show();
    });
  });

  effect(() => {
    if (open() && taken()) open.set(false);
  });
  let paletteWasOpen = untracked(paletteOpen);
  let dialogWasOpen = untracked(dialogOverMain);
  effect(() => {
    const palette = paletteOpen();
    const dialog = dialogOverMain();
    if (untracked(open)) {
      if (palette && !paletteWasOpen) open.set(false);
      else if ((paletteWasOpen && !palette) || (dialogWasOpen && !dialog)) takeKeyboard();
    }
    paletteWasOpen = palette;
    dialogWasOpen = dialog;
  });

  // Another pane came to the front in some other way: from the sidebar's keys, a notification or
  // another device. A closed pane is no such case, since the overview stays for the next one.
  let frontPane = untracked(() => props.layout().focusedPaneId);
  /** The last pane closed from here. The layout can be without it before the cards are. */
  const closing = signal<string | null>(null);
  effect(() => {
    const { focusedPaneId } = props.layout();
    if (focusedPaneId === frontPane) return;
    const { panes } = untracked(props.overview);
    const closed =
      untracked(closing) === frontPane || !panes.some(({ paneId }) => paneId === frontPane);
    frontPane = focusedPaneId;
    if (!untracked(open)) return;
    if (closed) takeKeyboard();
    else open.set(false);
  });

  const choose = (paneId: string) => {
    open.set(false);
    void dispatch({ type: "focusPane", paneId }).then(() => focusTerminal(props.layout()));
  };

  /** The pane used before the one in front, of those in this Space. */
  const previousPane = () => {
    const { panes } = props.overview();
    const here = new Set(panes.filter(({ focused }) => !focused).map(({ paneId }) => paneId));
    here.delete(props.layout().focusedPaneId);
    return trail().find((paneId) => here.has(paneId)) ?? null;
  };

  const draw = () => {
    // An expression in a prop runs again at each read of it.
    const words = readWords();
    const previousPaneId = previousPane();
    return (
      <PaneOverview
        overview={props.overview}
        words={words}
        letters={letters}
        previousPaneId={previousPaneId}
        plain={reduceTransparency()}
        keyboard={keyboard}
        onChoose={choose}
        onClosePane={(paneId) => {
          closing.set(paneId);
          void dispatch({ type: "closePane", paneId }).then(takeKeyboard);
        }}
        onSearchEverywhere={(query) => {
          open.set(false);
          searchEverywhereFor(query, props.layout().focusedPaneId);
        }}
        onLeave={leave}
      />
    );
  };
  return <>{() => (open() ? untracked(draw) : null)}</>;
}

function reduceTransparency(): boolean {
  try {
    return SigoShell.reduceTransparency();
  } catch {
    // Standalone component tests can render without the native shell module.
    return false;
  }
}

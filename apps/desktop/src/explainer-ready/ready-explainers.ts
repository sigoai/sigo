import { type Accessor, signal } from "nsh";
import type { ExplainerReadyCardVm, ExplainerReadySnapshot, ShortcutsSnapshot } from "sigo-native";

interface ReadyExplainerSource {
  readonly cards: Accessor<ExplainerReadySnapshot>;
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
}

const source = signal<ReadyExplainerSource | undefined>(undefined);

/** Gives the panes, the menu and the Command palette the one source of ready Explainers. */
export function connectReadyExplainers(next: ReadyExplainerSource): void {
  source.set(next);
}

/** The ready Explainer that the terminal on `paneId` published, if its card is still there. */
export function readyExplainerOn(paneId: string): ExplainerReadyCardVm | undefined {
  return source()
    ?.cards()
    .cards.find((card) => card.paneId === paneId);
}

export function shortcutPreferences(): ShortcutsSnapshot["preferences"] | undefined {
  return source()?.shortcuts().preferences;
}

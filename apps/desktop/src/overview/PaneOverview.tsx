import {
  type Accessor,
  cleanup,
  computed,
  effect,
  type KeyEvent,
  keymap,
  signal,
  Text,
  untracked,
  View,
  type ViewRef,
} from "nsh";
import { Button as NshButton, Input } from "nsh/base";
import type { PaneOverviewSliceVm } from "sigo-native";

import { CapsuleButton, Icon, Scroll } from "../ui/index.ts";
import {
  CARD_GAP,
  CARD_WIDTH,
  columnsFor,
  type Direction,
  firstChoice,
  moveChoice,
  overviewCards,
  type PaneWords,
} from "./pane-overview-model.ts";
import { KeyBadge, PaneCard } from "./PaneCard.tsx";

/** What an agent does goes on while the overview is open, so the times do too. */
const CLOCK_MS = 30_000;

const ARROWS: Readonly<Record<string, Direction>> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

export interface PaneOverviewProps {
  readonly overview: Accessor<PaneOverviewSliceVm>;
  readonly words: Accessor<ReadonlyMap<string, PaneWords>>;
  /** The letter of each pane, by its ID. */
  readonly letters: Accessor<ReadonlyMap<string, string>>;
  readonly previousPaneId: string | null;
  /** Reduce transparency is on: a darker veil and no blur. */
  readonly plain: boolean;
  /** Another number gives it the keyboard back, after a dialog or a closed pane had it. */
  readonly keyboard: Accessor<number>;
  readonly now?: () => number;
  readonly onChoose: (paneId: string) => void;
  readonly onClosePane: (paneId: string) => void;
  readonly onSearchEverywhere: (query: string) => void;
  readonly onLeave: () => void;
}

/**
 * The mask hides nothing. With one the blur has the radius given here; without, macOS draws a system
 * material that blurs and tints until nothing behind can be made out.
 */
const BLUR = {
  backdropFilter: "blur(12px)",
  maskImage: "linear-gradient(black, black)",
  pointerEvents: "none",
} as const;

/** Every pane of the Space in front, one card each, over the whole window (decision 0261). */
export function PaneOverview(props: PaneOverviewProps) {
  const clock = props.now ?? Date.now;
  const now = signal(clock());
  const ticking = setInterval(() => now.set(clock()), CLOCK_MS);
  cleanup(() => clearInterval(ticking));

  const width = signal(0);
  const query = signal("");
  const searching = signal(false);
  const composing = signal(false);
  const picked = signal<string | null>(null);
  const box = signal<ViewRef | null>(null);
  const field = signal<ViewRef | null>(null);
  const cardViews = new Map<string, ViewRef>();

  const cards = computed(() =>
    overviewCards(props.overview(), { query: query(), now: now(), words: props.words() }),
  );
  const total = computed(() => props.overview().panes.length);
  const nothing = computed(() => query().trim() !== "" && cards().length === 0);
  const columns = computed(() => columnsFor(width(), cards().length));
  const chosen = computed(() => {
    const own = picked();
    if (own !== null && cards().some(({ paneId }) => paneId === own)) return own;
    // The first match is the best guess once there are words to go by.
    if (query().trim() !== "") return cards()[0]?.paneId ?? null;
    return firstChoice(cards(), props.previousPaneId);
  });

  effect(() => {
    props.keyboard();
    // A search that has words goes on: without the focus its letters would be keys of the cards.
    const holder = untracked(query) === "" ? box : field;
    const view = holder();
    // The view can take the keyboard once it is in the window.
    queueMicrotask(() => {
      if (view && untracked(holder) === view) view.focus();
    });
  });
  effect(() => {
    const id = chosen();
    // The card can be a new one, which has a place only after this turn.
    if (id) queueMicrotask(() => cardViews.get(id)?.reveal({ vertical: "nearest" }));
  });

  const move = (direction: Direction) => {
    const index = cards().findIndex(({ paneId }) => paneId === chosen());
    if (index < 0) return;
    picked.set(cards()[moveChoice(index, direction, columns(), cards().length)]?.paneId ?? null);
  };
  const choose = () => {
    const id = chosen();
    if (id) props.onChoose(id);
    else if (nothing()) props.onSearchEverywhere(query().trim());
  };
  const setQuery = (value: string) => {
    query.set(value);
    picked.set(null);
  };
  const escape = () => {
    if (!searching()) {
      props.onLeave();
      return;
    }
    setQuery("");
    box()?.focus();
  };

  // The native field editor keeps these from `onKeyDown`. While an input method composes they are
  // its own: Return takes the word and the arrows go through its list.
  effect(() => {
    if (!searching() || composing()) return;
    const own = { when: "always", forFocus: true } as const;
    const unbind = [
      ...(["left", "right", "up", "down"] as const).map((direction) =>
        keymap.bind(direction, () => move(direction), { ...own, repeat: true }),
      ),
      keymap.bind("enter", choose, own),
      keymap.bind("escape", escape, own),
    ];
    return () => {
      for (const release of unbind) release();
    };
  });

  const handleKeyDown = (event: KeyEvent) => {
    if (searching()) return;
    const { alt, control, platform } = event.modifiers;
    if (alt || control || platform) return;
    const arrow = ARROWS[event.key];
    if (arrow) {
      move(arrow);
      return;
    }
    if (event.repeat) return;
    if (event.key === "Enter") choose();
    else if (event.key === "Escape") escape();
    else {
      // A keyboard with another script still has its keys in the same places.
      const typed = event.key.toUpperCase();
      const latin = /^[A-Z]$/u.test(typed);
      if (event.key === "/" || (!latin && event.code === "Slash")) {
        field()?.focus();
        return;
      }
      const letter = latin ? typed : /^Key([A-Z])$/u.exec(event.code)?.[1];
      const held = [...props.letters()].find(([, own]) => own === letter);
      if (held) props.onChoose(held[0]);
    }
  };

  const spaceName = () => props.overview().spaceName;
  return (
    // A press beside the cards leaves. The view with the keyboard takes no press of its own, or
    // Return would press it.
    <View
      testID="pane-overview"
      focusable={false}
      class="absolute inset-0 cursor-default select-none"
      onPress={props.onLeave}
    >
      {props.plain ? null : <View class="absolute inset-0" style={BLUR} />}
      <View
        class={`absolute inset-0 bg-fill-scrim ${props.plain ? "opacity-90" : "opacity-30"}`}
        style={{ pointerEvents: "none" }}
      />
      <View
        ref={(view) => box.set(view)}
        testID="overview-keys"
        role="dialog"
        accessibilityLabel={`All panes in ${spaceName()}`}
        focusable
        captureKeys="all"
        class="absolute inset-0 pt-11 flex-col outline-none"
        onLayout={({ bounds }) => width.set(bounds.size.width)}
        onKeyDown={handleKeyDown}
      >
        <View class="px-10 items-center">
          <View
            testID="overview-find"
            class={`h-9 w-[480px] max-w-full px-3 flex-row items-center gap-2 rounded-(--radius-row) corner-squircle bg-surface-popover shadow-md ${
              searching()
                ? "outline-2 -outline-offset-2 outline-line-focus"
                : "outline-[0.5px] outline-line"
            }`}
            onPress={() => field()?.focus()}
          >
            <Icon name="search" size="sm" tone="subtle" />
            <Input
              ref={(view: ViewRef) => field.set(view)}
              testID="overview-search"
              value={query()}
              placeholder={`Search panes in ${spaceName()}`}
              accessibilityLabel={`Search panes in ${spaceName()}`}
              class="min-w-0 flex-1 text-(--text-body) text-fg placeholder:text-fg-subtle"
              onChange={({ value }: { value: string }) => setQuery(value)}
              onFocus={() => searching.set(true)}
              onBlur={() => {
                searching.set(false);
                composing.set(false);
              }}
              onCompositionChange={(event: { composing: boolean }) =>
                composing.set(event.composing)
              }
            />
            <Text testID="overview-count" class="shrink-0 text-(--text-label) text-fg-subtle">
              {query().trim() === ""
                ? `${total()} ${total() === 1 ? "pane" : "panes"}`
                : `${cards().length} of ${total()}`}
            </Text>
            {() => (searching() ? null : <KeyBadge testID="overview-slash" label="/" />)}
          </View>
        </View>
        <NshButton
          testID="overview-leave"
          focusable={false}
          class="absolute top-12 right-10 h-7 px-2 flex-row items-center gap-1.5 rounded-(--radius-capsule) cursor-default hover:bg-fill-hover"
          accessibilityLabel="Close"
          onPress={props.onLeave}
        >
          <Text class="text-(--text-label) text-fg-muted">esc</Text>
          <Icon name="x" size="xs" tone="muted" />
        </NshButton>
        {() =>
          nothing() ? (
            <View testID="overview-nothing" role="status" class="pt-10 items-center gap-3">
              <Text class="text-(--text-body) text-fg-muted">
                {`No pane in ${spaceName()} matches \u201c${query().trim()}\u201d.`}
              </Text>
              <CapsuleButton
                testID="overview-everywhere"
                tone="filled"
                label="Search everywhere"
                keys="⏎"
                onPress={() => props.onSearchEverywhere(query().trim())}
              />
            </View>
          ) : null
        }
        <Scroll class="flex-1" contentClass="pt-6 pb-10 px-10 items-center">
          <View
            testID="overview-panes"
            role="listbox"
            accessibilityLabel="Panes"
            class="flex-row flex-wrap"
            style={{
              gap: CARD_GAP,
              width: columns() * CARD_WIDTH + (columns() - 1) * CARD_GAP,
            }}
          >
            <Each of={cards()} key={(card) => card.paneId}>
              {(card) => {
                const id = untracked(card).paneId;
                return (
                  <PaneCard
                    card={card}
                    query={query}
                    letter={() => (searching() ? null : (props.letters().get(id) ?? null))}
                    chosen={() => chosen() === id}
                    online={() => props.overview().online}
                    onRef={(view) => {
                      if (view) cardViews.set(id, view);
                      else cardViews.delete(id);
                    }}
                    onPress={() => props.onChoose(id)}
                    onClose={() => props.onClosePane(id)}
                  />
                );
              }}
            </Each>
          </View>
        </Scroll>
      </View>
    </View>
  );
}

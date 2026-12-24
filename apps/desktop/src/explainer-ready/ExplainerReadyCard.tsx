import { shortcutTriggerLabel } from "@sigo/keymap";
import { type Accessor, computed, Image, signal, Text, View } from "nsh";
import { type ExplainerReadyCardVm, SigoExplainerReady, SigoWebSurface } from "sigo-native";

import {
  parseDesktopKeyboardPreferences,
  resolveDesktopBindings,
} from "../shortcuts/nsh-keymap.ts";
import { CapsuleButton } from "../ui/index.ts";
import {
  READY_CARD_INSET,
  READY_CARD_PICTURE_MIN_WIDTH,
  readyCardBottom,
} from "./ready-card-place.ts";
import { readyExplainerOn, shortcutPreferencesJson } from "./ready-explainers.ts";

export interface ExplainerReadyCardProps {
  readonly card: ExplainerReadyCardVm;
  readonly picture: Accessor<boolean>;
  /** Key that opens it, shown while the key acts on this pane. */
  readonly keys: Accessor<string>;
  readonly onOpen: () => void;
  readonly onLater: () => void;
}

/** What an agent just published, in the terminal that published it (`DeskExplainerReader`, `ready`). */
export function ExplainerReadyCard(props: ExplainerReadyCardProps) {
  return (
    <View
      testID={`explainer-ready-${props.card.paneId}`}
      role="status"
      accessibilityLabel="Explainer ready"
      class="w-full max-w-[653px] flex-row gap-[18px] pt-[18px] pr-[18px] pb-4 pl-5 rounded-(--radius-panel) corner-squircle bg-surface-popover border-[0.5px] border-line-hair shadow-md"
    >
      <View class="min-w-0 flex-1 flex-col">
        <Text class="line-clamp-2 text-(--text-title-lg) leading-[24px] font-semibold text-fg select-none">
          {`“${props.card.title}” is ready`}
        </Text>
        <Text class="mt-[3px] text-(--text-body) text-fg-muted select-none">
          Read it, ask about any part of it, and share it if you like.
        </Text>
        <View class="mt-4 flex-row gap-2">
          <CapsuleButton
            testID={`explainer-ready-open-${props.card.paneId}`}
            tone="primary"
            size="lg"
            label="Open"
            keys={props.keys()}
            onPress={props.onOpen}
          />
          <CapsuleButton
            testID={`explainer-ready-later-${props.card.paneId}`}
            tone="quiet"
            size="lg"
            label="Later"
            onPress={props.onLater}
          />
        </View>
      </View>
      {() =>
        props.picture() ? (
          <View class="w-[152px] h-[96px] shrink-0 overflow-hidden rounded-(--radius-row) bg-surface-ground border-[0.5px] border-line">
            {props.card.thumbnail ? (
              <Image
                testID={`explainer-ready-picture-${props.card.paneId}`}
                src={props.card.thumbnail}
                class="w-full h-full object-cover"
              />
            ) : (
              // The page has no picture, or it is not here yet.
              <View
                testID={`explainer-ready-plain-${props.card.paneId}`}
                class="w-full h-full justify-end p-2.5 bg-fill-faint"
              >
                <Text class="line-clamp-3 text-(--text-title-lg) leading-[20px] font-semibold text-fg select-none">
                  {props.card.title}
                </Text>
              </View>
            )}
          </View>
        ) : null
      }
    </View>
  );
}

export interface PaneReadyExplainerProps {
  readonly paneId: string;
  readonly focused: Accessor<boolean>;
  readonly onOpen?: () => void;
  readonly onLater?: () => void;
}

/**
 * Keeps the ready card of one pane off the line with the cursor. It lies over the terminal, so the
 * terminal keeps its size, and nothing here takes the keyboard: the card goes when somebody types.
 */
export function PaneReadyExplainer(props: PaneReadyExplainerProps) {
  const pane = signal({ width: 0, height: 0 });
  const cardHeight = signal(0);
  const card = computed(() => readyExplainerOn(props.paneId));
  const bottom = computed(() => {
    const current = card();
    if (!current || cardHeight() === 0 || pane().height === 0) return null;
    return readyCardBottom({
      paneHeight: pane().height,
      cardHeight: cardHeight(),
      cursorTop: current.cursorTop,
      cursorBottom: current.cursorBottom,
    });
  });
  // The cursor moves often; only these fields draw the card again.
  const shown = computed(
    () => {
      const current = card();
      return current && { ...current, cursorTop: 0, cursorBottom: 0 };
    },
    {
      equals: (a, b) =>
        a?.explainerId === b?.explainerId && a?.thumbnail === b?.thumbnail && a?.title === b?.title,
    },
  );
  const keys = computed(() => {
    const preferences = shortcutPreferencesJson();
    if (!shown() || !props.focused() || preferences === undefined) return "";
    const { bindings } = resolveDesktopBindings(parseDesktopKeyboardPreferences(preferences));
    const binding = bindings.find(({ action }) => action === "open-ready-explainer");
    return binding ? shortcutTriggerLabel(binding.trigger, true) : "";
  });

  const open = () => {
    if (props.onOpen) props.onOpen();
    else SigoExplainerReady.open(props.paneId);
  };
  const later = () => {
    if (props.onLater) {
      props.onLater();
      return;
    }
    SigoExplainerReady.dismiss(props.paneId);
    // The press must not leave the keyboard on a card that is gone.
    void SigoWebSurface.focusPane("").catch(() => {
      // The pane can close at the same moment.
    });
  };

  return (
    <View
      class="absolute inset-0"
      style={{ pointerEvents: "box-none" }}
      onLayout={(event) => pane.set(event.bounds.size)}
    >
      {() => {
        const current = shown();
        if (!current) return null;
        return (
          <View
            class="absolute items-start"
            style={{
              left: READY_CARD_INSET,
              right: READY_CARD_INSET,
              bottom: bottom() ?? READY_CARD_INSET,
              // It is measured before it is shown.
              visibility: bottom() === null ? "hidden" : "visible",
              pointerEvents: bottom() === null ? "none" : "box-none",
            }}
            onLayout={(event) => cardHeight.set(event.bounds.size.height)}
          >
            <ExplainerReadyCard
              card={current}
              picture={() => pane().width >= READY_CARD_PICTURE_MIN_WIDTH}
              keys={keys}
              onOpen={open}
              onLater={later}
            />
          </View>
        );
      }}
    </View>
  );
}

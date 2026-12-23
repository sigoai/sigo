import {
  type Accessor,
  cleanup,
  computed,
  effect,
  keymap,
  type Signal,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import type { AgentAvailabilityVm, SidebarBotsSliceVm, SidebarSpacesSliceVm } from "sigo-native";

import { bindAnswerKeys } from "../shortcuts/answer-keys.ts";
import { currentTimeMs, formatRelativeTime } from "../sidebar/spaces-model.ts";
import { CapsuleButton, Scroll, toast } from "../ui/index.ts";
import { type AgentPreset, installedAgents } from "./agent-presets.ts";
import type { HomeActions } from "./home-actions.ts";
import { type HomeAnswer, type HomeCard, homeTitle } from "./home-stack.ts";
import type { HomeStore } from "./home-store.ts";
import { resolveHomeTarget } from "./home-targets.ts";
import { HomeCardView } from "./HomeCardView.tsx";
import { HomeMessageField } from "./HomeMessageField.tsx";
import { HomeTrays } from "./HomeTrays.tsx";

/** What the person was writing. Lives as long as the window, so leaving Home keeps it. */
export interface HomeDraft {
  readonly text: Signal<string>;
  readonly spaceId: Signal<string>;
  readonly preset: Signal<string>;
  /** `⌘N` was pressed: the person came to hand something off (decision 0174). */
  readonly toField: Signal<boolean>;
}

export function createHomeDraft(): HomeDraft {
  return { text: signal(""), spaceId: signal(""), preset: signal(""), toField: signal(false) };
}

export interface HomePageProps {
  readonly store: HomeStore;
  readonly draft: HomeDraft;
  readonly spaces: Accessor<SidebarSpacesSliceVm | undefined>;
  readonly bots: Accessor<SidebarBotsSliceVm | undefined>;
  readonly actions: HomeActions;
  /** Something lies over Home and has the keyboard. */
  readonly covered?: Accessor<boolean>;
  readonly nowMs?: number;
  readonly skipNativePopup?: boolean;
}

const CLOCK_MS = 30_000;

/** Everything a card shows: when it changes, the person has something new to read. */
function faceOf(card: HomeCard | undefined): string {
  return card
    ? JSON.stringify([card.key, card.name, card.title, card.note, card.command, card.answers])
    : "";
}

/**
 * Home: what waits for you, the field to hand something off, and your computers (`DeskHome`,
 * decisions 0169, 0173 and 0174).
 */
export function HomePage(props: HomePageProps) {
  const { store, draft, actions } = props;
  const now = signal(props.nowMs ?? currentTimeMs());
  const availability = signal<AgentAvailabilityVm | null>(null);
  const starting = signal(false);
  const typing = signal(false);

  const cards = store.cards;
  const front = computed(() => cards()[0]);
  const target = computed(() => resolveHomeTarget(props.spaces(), draft.spaceId()));
  const isElsewhere = () => target()?.space.spaceId !== props.spaces()?.activeSpaceId;
  const agents = computed(() =>
    // What is installed is known for the computer in front only.
    installedAgents(
      target()?.computer.environmentId === props.spaces()?.activeEnvironmentId
        ? availability()
        : null,
    ),
  );
  const agent = computed<AgentPreset | undefined>(
    () => agents().find((one) => one.preset === draft.preset()) ?? agents()[0],
  );

  // Home opens on the first card, or in the message field when nothing waits. Later cards take the
  // keyboard only when the person dealt with the one before, never from a field.
  if (!untracked(front)) draft.toField.set(true);
  const cardTakesFocus = signal(!untracked(draft.toField));
  const takeFocus = () => {
    const takes = untracked(() => cardTakesFocus() && !typing());
    cardTakesFocus.set(false);
    return takes;
  };
  const answer = (card: HomeCard, given: HomeAnswer) => {
    cardTakesFocus.set(true);
    store.answer(card, given);
  };
  const undo = () => {
    cardTakesFocus.set(true);
    store.undo();
  };

  const clock = setInterval(() => {
    if (props.nowMs === undefined) now.set(currentTimeMs());
  }, CLOCK_MS);
  cleanup(() => clearInterval(clock));

  void actions.availability().then(
    (found) => availability.set(found),
    () => {
      // Unknown: every agent is offered, and its terminal says when it is missing.
    },
  );

  const keysWork = computed(() => !typing() && !props.covered?.());
  const keysCount = bindAnswerKeys({
    face: () => faceOf(front()),
    enabled: keysWork,
    onKey: (key) => {
      const card = front();
      const given = card?.answers.find((one) => one.key === key);
      if (card && given) answer(card, given);
    },
  });
  effect(() => {
    if (store.notice()?.kind !== "held") return;
    return keymap.bind("mod+z", undo, { when: "notEditing" });
  });

  const start = () => {
    const [who, where] = [agent(), target()];
    if (!who || !where || starting()) return;
    const text = draft.text().trim();
    starting.set(true);
    void actions
      .start({ agent: who, spaceId: where.space.spaceId, elsewhere: isElsewhere(), text })
      .then(
        () => draft.text.set(""),
        () =>
          toast({
            tone: "danger",
            title: `Could not start ${who.label}`,
            description: `Check ${where.computer.name}, then try again. Your message is still here.`,
          }),
      )
      .finally(() => starting.set(false));
  };

  return (
    <View testID="home-page" accessibilityLabel="Home" class="relative flex-1 flex-col">
      <Scroll
        class="flex-1"
        contentClass="grow flex-col items-center justify-center px-10 pt-10 pb-16"
      >
        <Text
          testID="home-title"
          role="header"
          class={`shrink-0 text-(--text-display-sm) leading-[32px] font-semibold text-fg text-center ${front() ? "mb-[22px]" : "mb-4"}`}
        >
          {homeTitle(cards())}
        </Text>
        <Each of={cards().slice(0, 1)} key={faceOf}>
          {(card) => (
            <HomeCardView
              card={card()}
              time={formatRelativeTime(card().since, now())}
              problem={() => store.problemOf(card())}
              behind={() => cards().length - 1}
              takeFocus={takeFocus}
              keysWork={keysWork}
              onAnswer={(given) => answer(card(), given)}
              onApproveKey={() => {
                const [approve] = card().answers;
                if (approve && keysCount()) answer(card(), approve);
              }}
              onLater={() => {
                cardTakesFocus.set(true);
                store.later(card());
              }}
              onOpen={() => actions.open(card().source, props.bots())}
            />
          )}
        </Each>
        <HomeMessageField
          text={draft.text}
          toField={draft.toField}
          onText={(text) => draft.text.set(text)}
          spaces={props.spaces}
          target={target}
          onTarget={(spaceId) => draft.spaceId.set(spaceId)}
          agents={agents}
          agent={agent}
          onAgent={(next) => draft.preset.set(next.preset)}
          starting={starting}
          onStart={start}
          choosePaths={actions.choosePaths}
          onFocusChange={(focused) => typing.set(focused)}
          {...(props.skipNativePopup && { skipNativePopup: true })}
        />
        <HomeTrays
          spaces={props.spaces}
          inbox={store.inbox}
          bots={props.bots}
          targetSpaceId={() => target()?.space.spaceId ?? ""}
          onTarget={(spaceId) => draft.spaceId.set(spaceId)}
          onOpen={(entry) => actions.openEntry(entry, props.bots())}
          nowMs={now}
        />
      </Scroll>
      <HomeAnswerNotice store={store} onUndo={undo} />
    </View>
  );
}

/** `Answered “Yes”`, whose it was, and the way back for five seconds. */
function HomeAnswerNotice(props: { readonly store: HomeStore; readonly onUndo: () => void }) {
  const { store } = props;
  return (
    <View
      class="absolute inset-x-0 bottom-3.5 px-4 items-center"
      style={{ pointerEvents: "box-none" }}
    >
      {() => {
        const notice = store.notice();
        if (!notice) return null;
        const isHeld = notice.kind === "held";
        return (
          <View
            testID="home-notice"
            role="status"
            accessibilityLiveRegion="polite"
            class={`max-w-full flex-row items-center gap-3 py-2 pl-4 rounded-(--radius-card) corner-squircle bg-surface-popover border border-line shadow-md ${isHeld ? "pr-2" : "pr-4"}`}
          >
            <View class="min-w-0 shrink flex-col gap-px">
              <Text class="text-(--text-body) leading-[18px] font-medium text-fg truncate select-none">
                {isHeld ? `Answered “${notice.answer}”` : "Already answered on another device"}
              </Text>
              <Text class="text-(--text-label) leading-[16px] text-fg-muted truncate select-none">
                {notice.name}
              </Text>
            </View>
            {isHeld ? (
              <CapsuleButton testID="home-undo" label="Undo" keys="⌘Z" onPress={props.onUndo} />
            ) : null}
          </View>
        );
      }}
    </View>
  );
}

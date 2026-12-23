import { type Accessor, computed, effect, type JSX, signal, Text, View } from "nsh";

import {
  AgentMark,
  type BrandMarkId,
  CapsuleButton,
  CARD_CLASS,
  EmptyArt,
  type EmptyArtShape,
  Icon,
  Notice,
} from "../ui/index.ts";
import { CARD_GAP } from "./narrow-window.ts";

export type EmptyWorkKind = "loading" | "loadingLong" | "noCore" | "noSpace" | "emptySpace";

/** An agent that can start in a Space without terminals. */
export interface EmptyWorkAgent {
  readonly mark: BrandMarkId;
  readonly label: string;
  readonly onPress: () => void;
}

/** A load that is over sooner shows nothing (rule M10). */
const LOADING_SHOWN_MS = 300;
/** Then it says what it waits for and offers a way out (rule M10). */
const LOADING_LONG_MS = 10_000;

/** A title and lines of text, as wide as those of the panes on the board. */
const LOADING_PANES = [
  { grow: 1.4, surface: "bg-surface-pane", title: 24, lines: [62, 48, 55, 36, 58, 41] },
  { grow: 1, surface: "bg-surface-pane-dim", title: 30, lines: [70, 52, 64] },
] as const;

export interface DeskStateEmptyWorkViewProps {
  readonly kind: EmptyWorkKind | Accessor<EmptyWorkKind>;
  /** False while another page is in front, so its waiting does not count. */
  readonly active?: Accessor<boolean>;
  /** The window is too narrow for a split. */
  readonly onePane?: Accessor<boolean>;
  readonly onFindAgain?: () => void;
  readonly onOpenSettings?: () => void;
  readonly onNewSpace?: () => void;
  /** Name of the Space in front. */
  readonly spaceName?: Accessor<string>;
  /** The agents of the computer in front, the same as in the menu of `+`. */
  readonly agents?: Accessor<readonly EmptyWorkAgent[]>;
  readonly onOpenTerminal?: () => void;
}

/**
 * Main Stage while there is nothing to show (`DeskStateEmptyWork.dc.html`, `DP-012`, `DP-013`,
 * SIGO-1104, decision 0179). The sidebar stays mounted and usable, and so do the tabs of a Space
 * without terminals.
 */
export function DeskStateEmptyWorkView(props: DeskStateEmptyWorkViewProps) {
  const given = computed<EmptyWorkKind>(() =>
    typeof props.kind === "function" ? props.kind() : props.kind,
  );
  const isLoading = computed(() => given() === "loading" || given() === "loadingLong");
  const active = () => props.active?.() !== false;
  const waited = signal<"no" | "some" | "long">("no");
  const tries = signal(0);
  effect(() => {
    tries();
    if (given() !== "loading" || !active()) return;
    const some = setTimeout(() => waited.set("some"), LOADING_SHOWN_MS);
    const long = setTimeout(() => waited.set("long"), LOADING_LONG_MS);
    return () => {
      clearTimeout(some);
      clearTimeout(long);
      waited.set("no");
    };
  });
  const isLong = computed(() => given() === "loadingLong" || waited() === "long");
  const hasShape = computed(() => given() === "loadingLong" || waited() !== "no");

  return (
    <View testID="desk-state-empty-work" class="relative flex-1">
      {() => {
        const kind = given();
        if (kind === "noCore") {
          return (
            <EmptyPage
              testID="empty-work-no-core"
              shape="computer"
              title="Sigo did not find what runs your terminals"
              detail="Start herdr-core on this computer, or choose another one in Settings."
              active={active}
            >
              <CapsuleButton
                testID="empty-work-find-again"
                size="lg"
                tone="primary"
                label="Look again"
                onPress={() => props.onFindAgain?.()}
              />
              <CapsuleButton
                testID="empty-work-choose-core"
                size="lg"
                tone="quiet"
                label="Open Settings"
                onPress={() => props.onOpenSettings?.()}
              />
            </EmptyPage>
          );
        }
        if (kind === "noSpace") {
          return (
            <EmptyPage
              testID="empty-work-no-space"
              shape="mark"
              title="Put your agents to work"
              detail="A Space is a folder where they keep working after you close Sigo."
              active={active}
            >
              <CapsuleButton
                testID="empty-work-new-space"
                size="lg"
                tone="primary"
                label="New Space"
                onPress={() => props.onNewSpace?.()}
              />
            </EmptyPage>
          );
        }
        if (kind === "emptySpace") {
          return (
            <EmptyPage
              testID="empty-work-empty-space"
              shape="terminal"
              title={`What’s next in ${props.spaceName?.() || "this Space"}?`}
              detail="Start an agent, or open a terminal."
              active={active}
            >
              {() =>
                (props.agents?.() ?? []).map(({ mark, label, onPress }) => (
                  <CapsuleButton
                    testID={`empty-work-start-${mark}`}
                    size="lg"
                    tone="filled"
                    label={label}
                    mark={() => <AgentMark agent={mark} />}
                    onPress={onPress}
                  />
                ))
              }
              <CapsuleButton
                testID="empty-work-start-terminal"
                size="lg"
                tone="filled"
                label="Terminal"
                mark={() => <Icon name="terminal" size="md" />}
                onPress={() => props.onOpenTerminal?.()}
              />
            </EmptyPage>
          );
        }
        return (
          <View
            testID="desk-state-loading"
            role="region"
            accessibilityLabel="Loading your terminals"
            class="flex-1 flex-row"
            style={{ gap: CARD_GAP }}
          >
            {() =>
              hasShape()
                ? LOADING_PANES.slice(0, props.onePane?.() ? 1 : 2).map((pane) => (
                    <LoadingPane {...pane} />
                  ))
                : null
            }
          </View>
        );
      }}
      {() =>
        isLong() && isLoading() ? (
          <Notice
            testID="desk-state-loading-long"
            text="Your terminals take longer than usual"
            detail="What is running is not affected."
            action={{
              label: "Try again",
              testID: "empty-work-try-again",
              onPress: () => {
                tries.update((count) => count + 1);
                props.onFindAgain?.();
              },
            }}
          />
        ) : null
      }
    </View>
  );
}

function LoadingPane(props: {
  readonly grow: number;
  readonly surface: string;
  readonly title: number;
  readonly lines: readonly number[];
}) {
  return (
    <View
      testID="desk-state-loading-pane"
      class={`min-w-0 flex-col px-6 pt-[17px] ${CARD_CLASS} ${props.surface}`}
      style={{ flexGrow: props.grow, flexBasis: 0 }}
    >
      <View
        class="h-2.5 mb-7 rounded-(--radius-capsule) bg-fill-strong"
        style={{ width: `${props.title}%` }}
      />
      {props.lines.map((width) => (
        <View
          class="h-2.5 mb-[9px] rounded-(--radius-capsule) bg-fill-regular"
          style={{ width: `${width}%` }}
        />
      ))}
    </View>
  );
}

/** One sentence, one line and the button that fills the page (rule M9). */
function EmptyPage(props: {
  readonly testID: string;
  readonly shape: EmptyArtShape;
  readonly title: string;
  readonly detail: string;
  readonly active: Accessor<boolean>;
  readonly children: JSX.Element;
}) {
  return (
    <View
      testID={props.testID}
      role="region"
      accessibilityLabel={props.title}
      class={`flex-1 items-center justify-center px-8 pt-8 pb-[72px] bg-surface-pane ${CARD_CLASS}`}
    >
      <View class="w-full max-w-[480px] flex-col items-center gap-1">
        <EmptyArt shape={props.shape} active={props.active()} />
        <Text
          testID="desk-state-empty-work-heading"
          class={`text-(--text-headline) leading-[30px] font-semibold text-fg text-center ${props.shape === "mark" ? "" : "mt-3"}`}
        >
          {props.title}
        </Text>
        <Text
          testID="desk-state-empty-work-body"
          class="mt-0.5 text-(--text-body-lg) leading-[22px] text-fg-muted text-center"
        >
          {props.detail}
        </Text>
        <View class="mt-[18px] flex-row flex-wrap items-center justify-center gap-2">
          {props.children}
        </View>
      </View>
    </View>
  );
}

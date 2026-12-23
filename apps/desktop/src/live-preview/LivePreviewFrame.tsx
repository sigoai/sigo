import { type Accessor, computed, effect, type JSX, keymap, reduceMotion, Text, View } from "nsh";
import type { LivePreviewWindowVm } from "sigo-native";

import {
  acquireBrailleClock,
  CapsuleButton,
  CARD_CLASS,
  currentBrailleGlyph,
  IconButton,
  Tooltip,
} from "../ui/index.ts";
import {
  canReload,
  computerName,
  type LivePreviewAction,
  livePreviewMessage,
} from "./live-preview-copy.ts";

export const LIVE_PREVIEW_HEADER_HEIGHT = 44;

export interface LivePreviewFrameProps {
  readonly preview: Accessor<LivePreviewWindowVm>;
  /** The user's page. It stays mounted, and is hidden while there is none to show. */
  readonly page: (shown: Accessor<boolean>) => JSX.Element;
  readonly onBack: () => void;
  readonly onForward: () => void;
  readonly onReload: () => void;
  readonly onAction: (action: LivePreviewAction) => void;
}

/**
 * Sigo's frame around the page of a Live Preview (`DeskLivePreview`, Decision 0172). The page is a
 * card in it and can never draw over it, and nothing that Sigo says moves the page.
 */
export function LivePreviewFrame(props: LivePreviewFrameProps) {
  const vm = () => props.preview();
  // Compared by value, so another field of the snapshot does not rebuild the message.
  const message = computed(() => JSON.stringify(livePreviewMessage(vm())));
  const shown = computed(() => message() === "null");
  const back = computed(() => shown() && vm().canGoBack);
  const forward = computed(() => shown() && vm().canGoForward);
  const reload = computed(() => canReload(vm()));

  effect(() => {
    // The page has the keyboard most of the time, so these act over it.
    const options = { when: "always", overFocused: true } as const;
    const unbind = [
      keymap.bind("cmd+[", () => back() && props.onBack(), options),
      keymap.bind("cmd+]", () => forward() && props.onForward(), options),
      keymap.bind("cmd+r", () => reload() && props.onReload(), { ...options, repeat: false }),
    ];
    return () => {
      for (const dispose of unbind) dispose();
    };
  });

  return (
    <View
      testID="live-preview"
      role="group"
      accessibilityLabel="Live preview window"
      class="flex-1 flex-col px-2 pb-2 bg-surface-ground"
    >
      <View
        class="shrink-0 flex-row items-center gap-0.5 pl-[84px] pr-1"
        style={{ height: LIVE_PREVIEW_HEADER_HEIGHT }}
        desktop={{ windowDrag: true }}
      >
        <HeaderButton
          testID="live-preview-back"
          icon="chevron-left"
          label="Back"
          keys="⌘["
          enabled={back}
          onPress={props.onBack}
        />
        <HeaderButton
          testID="live-preview-forward"
          icon="chevron-right"
          label="Forward"
          keys="⌘]"
          enabled={forward}
          onPress={props.onForward}
        />
        <View class="ml-2 min-w-0 flex-1 flex-row items-center gap-2">
          <Text
            role="header"
            class="min-w-0 shrink truncate text-(--text-body) font-medium text-fg select-none"
          >
            {() => vm().title}
          </Text>
          <Text class="shrink-0 max-w-[40%] truncate text-(--text-body) text-fg-subtle select-none">
            {() => vm().computer}
          </Text>
        </View>
        {() =>
          vm().state === "reconnecting" ? (
            <View
              testID="live-preview-reconnecting"
              role="status"
              class="mr-2 shrink-0 flex-row items-center gap-1.5"
            >
              <Spinner size="sm" />
              <Text class="text-(--text-body) text-fg-subtle select-none">Reconnecting…</Text>
            </View>
          ) : null
        }
        <HeaderButton
          testID="live-preview-reload"
          icon="refresh-cw"
          label="Reload"
          keys="⌘R"
          enabled={reload}
          onPress={props.onReload}
        />
      </View>
      <View class={`relative flex-1 ${CARD_CLASS} bg-surface-pane`}>
        {props.page(shown)}
        {() =>
          vm().state === "offline" ? (
            <View
              class="absolute inset-x-0 bottom-4 flex-row justify-center px-4"
              style={{ pointerEvents: "none" }}
            >
              <View
                testID="live-preview-offline"
                role="status"
                class="flex-row items-center gap-2 px-3.5 py-2.5 rounded-(--radius-card) corner-squircle bg-surface-popover border border-line-overlay shadow-md"
              >
                <Text class="text-(--text-body) text-fg-on-popover select-none">
                  {`${computerName(vm())} is offline.`}
                </Text>
                <Text class="text-(--text-body) text-fg-muted select-none">
                  The page goes on when it is back.
                </Text>
              </View>
            </View>
          ) : null
        }
        {() => (message() === "null" ? null : <Message {...props} />)}
      </View>
    </View>
  );
}

function HeaderButton(props: {
  readonly testID: string;
  readonly icon: "chevron-left" | "chevron-right" | "refresh-cw";
  readonly label: string;
  readonly keys: string;
  readonly enabled: Accessor<boolean>;
  readonly onPress: () => void;
}) {
  return (
    <View desktop={{ windowDrag: false }}>
      <IconButton
        testID={props.testID}
        icon={props.icon}
        class="disabled:opacity-40"
        accessibilityLabel={props.label}
        tooltip={<Tooltip>{`${props.label} ${props.keys}`}</Tooltip>}
        disabled={!props.enabled()}
        onPress={props.onPress}
      />
    </View>
  );
}

/** What the card says in place of the page. */
function Message(props: LivePreviewFrameProps) {
  const message = livePreviewMessage(props.preview());
  if (!message) return null;
  const waiting = message.kind === "waiting";
  return () =>
    props.preview().hasWords ? (
      <View
        testID="live-preview-message"
        role={waiting ? "status" : "alert"}
        class="absolute inset-0 flex-col items-center justify-center gap-1.5 px-6 pb-11"
      >
        {waiting ? (
          <View class="mb-2">
            <Spinner size="lg" />
          </View>
        ) : null}
        <Text
          role="header"
          class="text-center text-(--text-body-lg) leading-[20px] font-semibold text-fg select-none"
        >
          {message.title}
        </Text>
        {message.detail ? (
          <Text class="max-w-[400px] text-center text-(--text-body) leading-[18px] text-fg-muted select-none">
            {message.detail}
          </Text>
        ) : null}
        {message.buttons.length > 0 ? (
          <View class="mt-3.5 flex-row gap-2">
            {message.buttons.map((button, index) => (
              <CapsuleButton
                testID={`live-preview-${button.action}`}
                size="lg"
                tone={
                  message.kind === "stopped" && index === message.buttons.length - 1
                    ? "primary"
                    : "filled"
                }
                label={button.label}
                onPress={() => props.onAction(button.action)}
              />
            ))}
          </View>
        ) : null}
      </View>
    ) : null;
}

function Spinner(props: { readonly size: "sm" | "lg" }) {
  effect(() => (reduceMotion() ? undefined : acquireBrailleClock()));
  return (
    <Text
      accessible={false}
      class={`font-mono text-fg-subtle select-none ${props.size === "lg" ? "text-(--text-title-lg)" : "text-(--text-body)"}`}
    >
      {() => currentBrailleGlyph()}
    </Text>
  );
}

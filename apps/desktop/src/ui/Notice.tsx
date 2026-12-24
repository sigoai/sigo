import { type Accessor, computed, effect, signal, Text, View } from "nsh";

import { Button, CapsuleButton } from "./Button.tsx";
import { Icon } from "./Icon.tsx";

export interface NoticeAction {
  readonly label: string;
  /** Key that does the same, shown after the label. */
  readonly keys?: string;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
  readonly onPress: () => void;
}

export interface NoticeContent {
  readonly text: string;
  readonly detail?: string | undefined;
  /** Something goes on by itself. */
  readonly busy?: boolean;
  /** Opens the details, as an underlined link before the button. */
  readonly link?: NoticeAction | undefined;
  /** The way back, and the only filled button. */
  readonly action?: NoticeAction | undefined;
  /** The way on, as quiet as the words. Only the notice of a closed Space has it. */
  readonly other?: NoticeAction | undefined;
}

export interface NoticeProps extends NoticeContent {
  readonly testID?: string;
  /** Something did not work, so a screen reader says it at once. */
  readonly failed?: boolean;
  readonly onHover?: (over: boolean) => void;
}

/** Above the message field of a chat, else at the edge of the page. */
const ABOVE_FIELD = 148;
const AT_EDGE = 16;

const notices = signal<readonly symbol[]>([]);
const messageFields = signal(0);

/** For as long as a message field is at the bottom of the window. Returns the release. */
export function keepNoticesAboveField(): () => void {
  messageFields.update((count) => count + 1);
  return () => messageFields.update((count) => count - 1);
}

export const noticeBottom = () => (messageFields() > 0 ? ABOVE_FIELD : AT_EDGE);

/** A new notice stands in for the ones before it. True while no newer one is there. */
export function takeNoticeTurn(): Accessor<boolean> {
  const me = Symbol("notice");
  effect(() => {
    notices.update((all) => [...all, me]);
    return () => notices.update((all) => all.filter((entry) => entry !== me));
  });
  return computed(() => notices().at(-1) === me);
}

/** What a notice looks like: a sentence, what it means, and the way back. */
export function NoticeCard(props: NoticeContent) {
  return (
    <View
      class={`min-h-[44px] max-w-[560px] flex-row items-center gap-3 py-2 pl-4 rounded-(--radius-card) corner-squircle bg-surface-popover border border-line-overlay shadow-lg ${props.action ? "pr-2" : "pr-4"}`}
    >
      {props.busy ? <Icon name="loader-2" size="sm" tone="muted" class="animate-spin" /> : null}
      <View class="min-w-0 shrink flex-col gap-px">
        <Text class="text-(--text-body) leading-[18px] font-medium text-fg-on-popover truncate select-none">
          {props.text}
        </Text>
        {props.detail ? (
          <Text class="text-(--text-label) leading-[16px] text-fg-muted select-none">
            {props.detail}
          </Text>
        ) : null}
      </View>
      {props.link ? <Button variant="link" size="sm" {...props.link} /> : null}
      {props.other ? <CapsuleButton tone="quiet" {...props.other} /> : null}
      {props.action ? <CapsuleButton tone="filled" {...props.action} /> : null}
    </View>
  );
}

/**
 * One message of the window, at the bottom center of the page it lies in (`DeskShell` `toast`
 * and `workNotice`, rule M8).
 */
export function Notice(props: NoticeProps) {
  const isShown = takeNoticeTurn();
  return (
    <View
      class="absolute inset-x-0 px-4 items-center"
      style={{
        bottom: noticeBottom(),
        pointerEvents: "box-none",
        visibility: isShown() ? "visible" : "hidden",
      }}
    >
      <View
        class="max-w-full"
        role={props.failed ? "alert" : "status"}
        accessibilityLiveRegion={props.failed ? "assertive" : "polite"}
        accessibilityLabel={props.detail ? `${props.text}. ${props.detail}` : props.text}
        {...(props.testID !== undefined && { testID: props.testID })}
        onMouseEnter={() => props.onHover?.(true)}
        onMouseLeave={() => props.onHover?.(false)}
      >
        <NoticeCard {...props} />
      </View>
    </View>
  );
}

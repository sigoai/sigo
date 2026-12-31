import { type Accessor, computed, effect, signal, Text, View, split } from "nsh";

import { Button, CapsuleButton, IconButton } from "./Button.tsx";
import { glassClass, glassStyle } from "./Glass.ts";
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
  /** The way back. */
  readonly action?: NoticeAction | undefined;
  /** Closes it by hand. Only for a notice that also leaves by itself. */
  readonly onClose?: (() => void) | undefined;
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

const linkButton = (link: NoticeAction) => <Button variant="link" size="sm" {...link} />;
const actionButton = (action: NoticeAction) => <CapsuleButton tone="plain" {...action} />;

/**
 * What a notice looks like (decision 0223): one line in a capsule with the way back and a close
 * button, or a card when a line explains it. The frame is the one of the card in a chat.
 */
export function NoticeCard(props: NoticeContent) {
  const hasButton = () => props.action !== undefined || props.onClose !== undefined;
  const shape = () =>
    props.detail
      ? `py-2 rounded-(--radius-panel) corner-squircle ${hasButton() ? "pr-2" : "pr-4"}`
      : `py-1 rounded-(--radius-capsule) ${hasButton() ? "pr-1" : "pr-4"}`;
  return (
    <View
      class={`min-h-[36px] max-w-[560px] flex-row items-center gap-1 pl-4 ${glassClass("bg-surface-popover border-[0.5px] border-line shadow-md")} ${shape()}`}
      style={glassStyle()}
    >
      {props.busy ? (
        <Icon name="loader-2" size="sm" tone="muted" class="mr-1.5 animate-spin" />
      ) : null}
      <View class="mr-1 min-w-0 shrink flex-col gap-px">
        <Text class="text-(--text-body) leading-[18px] font-medium text-fg-on-popover truncate select-none">
          {props.text}
        </Text>
        {props.detail ? (
          <Text class="text-(--text-label) leading-[16px] text-fg-muted select-none">
            {props.detail}
          </Text>
        ) : null}
      </View>
      {props.link ? <View class="mx-1 shrink-0">{linkButton(props.link)}</View> : null}
      {props.action ? actionButton(props.action) : null}
      {props.onClose ? (
        <IconButton
          testID="notice-close"
          icon="x"
          iconSize="xs"
          class="shrink-0 rounded-(--radius-capsule)"
          accessibilityLabel="Close message"
          onPress={props.onClose}
        />
      ) : null}
    </View>
  );
}

/**
 * One message of the window, at the bottom center of the page it lies in (`DeskShell` `toast`
 * and `workNotice`, rule M8).
 */
export function Notice(props: NoticeProps) {
  const [passed] = split(props, ["testID"]);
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
        {...passed}
        onMouseEnter={() => props.onHover?.(true)}
        onMouseLeave={() => props.onHover?.(false)}
      >
        <NoticeCard {...props} />
      </View>
    </View>
  );
}

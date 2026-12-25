import { type Accessor, type JSX, Text, View } from "nsh";

import { CARD_CLASS, EmptyArt, type EmptyArtShape } from "../ui/index.ts";

/** One sentence, one line and the button that fills the page (rule M9). */
export function EmptyPage(props: {
  readonly testID: string;
  readonly shape: EmptyArtShape;
  readonly title: string;
  readonly detail: string;
  readonly active: Accessor<boolean>;
  readonly children?: JSX.Element;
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
          class={`text-[17px] leading-[24px] font-semibold text-fg text-center ${props.shape === "mark" ? "" : "mt-4"}`}
        >
          {props.title}
        </Text>
        <Text
          testID="desk-state-empty-work-body"
          class="text-(--text-body) leading-[20px] text-fg-muted text-center"
        >
          {props.detail}
        </Text>
        {props.children ? (
          <View class="mt-[18px] flex-row flex-wrap items-center justify-center gap-2">
            {props.children}
          </View>
        ) : null}
      </View>
    </View>
  );
}

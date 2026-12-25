import { type JSX, Text, View } from "nsh";

import { SETTINGS_ROW_LINE } from "./SettingsForm.tsx";

/** The parts of a Settings page that are not rows (Decision 0167). `SettingsForm.tsx` has the rows. */

export interface SettingsNoticeProps {
  title: string;
  description?: JSX.Element;
  role?: "status" | "alert";
  testID?: string;
  children?: JSX.Element;
}

/** Says what needs you, above the groups of a page. No tint: its place and its button are enough. */
export function SettingsNotice(props: SettingsNoticeProps) {
  return (
    <View
      role={props.role ?? "status"}
      class="flex-row items-center gap-2.5"
      {...(props.testID !== undefined && { testID: props.testID })}
    >
      <View class="flex-1 min-w-0 flex-col">
        <Text class="text-(--text-body) font-semibold text-fg">{props.title}</Text>
        {() =>
          props.description ? (
            <Text class="mt-0.5 text-(--text-label) leading-[16px] text-fg-muted">
              {props.description}
            </Text>
          ) : null
        }
      </View>
      {props.children}
    </View>
  );
}

/** Page name in the window header (17/22, the only use of that size). */
export function SettingsPageTitle(props: { title: string; testID?: string }) {
  return (
    <Text
      role="header"
      class="shrink text-[17px] leading-[22px] font-semibold text-fg select-none"
      {...(props.testID !== undefined && { testID: props.testID })}
    >
      {props.title}
    </Text>
  );
}

/** A page with nothing on it yet: one sentence, then what to do about it. */
export function SettingsEmpty(props: { text: string; testID?: string; children?: JSX.Element }) {
  return (
    <View
      class="flex-col items-start gap-[26px]"
      {...(props.testID !== undefined && { testID: props.testID })}
    >
      <Text class="text-(--text-body) text-fg">{props.text}</Text>
      {props.children}
    </View>
  );
}

/** Three quiet bars where rows will be. */
export function SettingsLoading(props: { label: string; testID?: string }) {
  return (
    <View
      role="status"
      accessibilityLabel={props.label}
      {...(props.testID !== undefined && { testID: props.testID })}
    >
      {(["34%", "26%", "40%"] as const).map((width) => (
        <View class={`h-[40px] justify-center ${SETTINGS_ROW_LINE}`}>
          <View class="h-2 rounded-(--radius-capsule) bg-fill-regular" style={{ width }} />
        </View>
      ))}
    </View>
  );
}

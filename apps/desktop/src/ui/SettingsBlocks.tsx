import { type JSX, Text, View } from "nsh";

/** The parts of a Settings page that are not rows (Decision 0167). `SettingsForm.tsx` has the rows. */

export interface SettingsNoticeProps {
  title: string;
  description?: string | undefined;
  role?: "status" | "alert";
  testID?: string;
  children?: JSX.Element;
}

/** Tinted block, only while something needs you. Its text stays on the rows' line. */
export function SettingsNotice(props: SettingsNoticeProps) {
  return (
    <View
      role={props.role ?? "status"}
      class="-mx-3.5 flex-row items-center gap-2.5 px-3.5 py-3 rounded-(--radius-card) corner-squircle bg-fill-faint"
      {...(props.testID !== undefined && { testID: props.testID })}
    >
      <View class="flex-1 min-w-0 flex-col">
        <Text class="text-(--text-body) text-fg">{props.title}</Text>
        {() =>
          props.description ? (
            <Text class="text-(--text-label) text-fg-subtle">{props.description}</Text>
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

export interface SettingsDialogBodyProps {
  title: string;
  description?: string;
  actions: JSX.Element;
  children?: JSX.Element;
}

/** Inside of a `Dialog size="confirm"`: title, what happens, controls, then actions on the right. */
export function SettingsDialogBody(props: SettingsDialogBodyProps) {
  return (
    <View class="flex-col gap-3.5">
      <Text role="header" class="text-[15px] leading-[20px] font-semibold text-fg">
        {props.title}
      </Text>
      {props.description !== undefined ? (
        <Text class="text-(--text-body) leading-[18px] text-fg-muted">{props.description}</Text>
      ) : null}
      {props.children}
      <View class="flex-row justify-end gap-2.5">{props.actions}</View>
    </View>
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
        <View class="h-[38px] justify-center">
          <View class="h-2 rounded-(--radius-capsule) bg-fill-regular" style={{ width }} />
        </View>
      ))}
    </View>
  );
}

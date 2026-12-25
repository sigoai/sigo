import { type JSX, Text, View } from "nsh";
import { Button as NshButton, Input, type InputProps, Slider, Switch } from "nsh/base";

import { Icon, type IconName } from "./Icon.tsx";
import { type DesktopMenuEntry, popupMenu } from "./Menu.ts";

/**
 * Settings form kit (Decisions 0167 and 0180): plain rows on the window surface, a line between two
 * rows of a group, and no box around a group. Every Settings page and startup recovery composes
 * these parts.
 */

export type SettingsButtonVariant = "plain" | "fix" | "primary" | "danger";

const PLAIN =
  "h-[26px] rounded-(--radius-inner) bg-transparent hover:bg-fill-hover active:bg-fill-selected";
/** Every button with a background is a 28px capsule in a row or notice (rule M5). */
const FILLED = "h-7 px-3 rounded-(--radius-capsule) font-medium hover:opacity-90 active:opacity-80";
/** A resting capsule: with no hue in the accent, a fill is what says "button" (Decision 0176). */
const CAPSULE =
  "h-7 px-3 rounded-(--radius-capsule) bg-fill-regular hover:bg-fill-hover active:bg-fill-selected";
/** The ring stands 2px off the control, so it shows around a fill of its own color. */
const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-line-focus";

const BUTTON_VARIANTS: Readonly<Record<SettingsButtonVariant, string>> = {
  plain: `${PLAIN} text-fg-muted`,
  fix: `${CAPSULE} text-accent`,
  primary: `${FILLED} bg-fill-primary text-fg-on-primary`,
  danger: `${FILLED} bg-danger text-fg-on-danger`,
};

export interface SettingsButtonProps {
  /** `fix` clears a problem, in a quiet capsule. `primary` is the one thing a page asks for. */
  variant?: SettingsButtonVariant;
  label: string;
  /** For `plain`: inside a tinted block or an action bar, where the hover fill keeps to the padding. */
  inset?: boolean;
  icon?: IconName;
  /** It opens a web page. */
  external?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  onPress: () => void;
}

/**
 * 26px high. `plain` is a word: at a row's end its text, not its hover fill, meets the column
 * edge. `fix`, `primary` and `danger` have a resting fill, and that fill meets the column edge.
 */
export function SettingsButton(props: SettingsButtonProps) {
  const variant = () => props.variant ?? "plain";
  const edge = () => {
    if (variant() !== "plain") return "";
    return props.inset ? "px-[9px]" : "px-[9px] -mr-[9px]";
  };
  return (
    <NshButton
      class={`shrink-0 flex-row items-center justify-center gap-1.5 text-(--text-body) cursor-default select-none disabled:opacity-45 ${FOCUS} ${BUTTON_VARIANTS[variant()]} ${edge()}`}
      disabled={props.disabled ?? false}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      {...(props.testID !== undefined && { testID: props.testID })}
      onPress={() => props.onPress()}
    >
      {props.icon ? <Icon name={props.icon} size="xs" tone="muted" /> : null}
      <Text class="select-none">{props.label}</Text>
      {props.external ? (
        <Icon name="external-link" size="xs" tone={variant() === "fix" ? "accent" : "muted"} />
      ) : null}
    </NshButton>
  );
}

/** Line above every row but the first of its parent, so rows stand in a `SettingsSection`. */
export const SETTINGS_ROW_LINE = "border-t border-line first:border-transparent";

export interface SettingsSectionProps {
  /** Only when the rows need a name. */
  title?: string;
  /** Quiet text at the end of the label line. */
  value?: string;
  testID?: string;
  children?: JSX.Element;
}

export function SettingsSection(props: SettingsSectionProps) {
  return (
    <View class="flex-col" {...(props.testID !== undefined && { testID: props.testID })}>
      {props.title !== undefined ? (
        <View class="mb-0.5 flex-row">
          <Text role="header" class="flex-1 text-(--text-label) text-fg-subtle">
            {props.title}
          </Text>
          {props.value !== undefined ? (
            <Text class="text-(--text-label) text-fg-subtle">{props.value}</Text>
          ) : null}
        </View>
      ) : null}
      <View class="flex-col">{props.children}</View>
    </View>
  );
}

export interface SettingsRowProps {
  title: string;
  /** A 15px mark before the title. */
  mark?: JSX.Element;
  /** One quiet word beside the title, such as `Fixed`. */
  tag?: string;
  /** Only what the title does not say. */
  description?: string | undefined;
  tone?: "default" | "attention" | "danger";
  /** The current value, quiet, before any control. */
  value?: string | undefined;
  valueTone?: "default" | "attention";
  /** Rows of a long list, and the keys in it: closer together, smaller value. */
  dense?: boolean;
  /** Extra lines under the description. */
  detail?: JSX.Element;
  role?: "status" | "alert";
  descriptionTestID?: string;
  testID?: string;
  /** Makes the whole row a button. A chevron says it opens a page. */
  onPress?: (() => void) | undefined;
  chevron?: "page" | "open" | "closed";
  /** Controls at the end of the row. */
  children?: JSX.Element;
}

const TONES = {
  default: "text-fg-subtle",
  attention: "text-status-attention",
  danger: "text-danger",
} as const;

export function SettingsRow(props: SettingsRowProps) {
  const height = () => {
    if (props.description || props.detail) return props.dense ? "min-h-[48px]" : "min-h-[52px]";
    return props.dense ? "min-h-[34px]" : "min-h-[40px]";
  };
  const content = () => (
    <>
      {props.mark}
      <View class="flex-1 min-w-0 flex-col">
        <View class="flex-row items-center gap-2">
          <Text class="shrink min-w-0 text-(--text-body) text-fg">{props.title}</Text>
          {() =>
            props.tag ? (
              <Text class="shrink-0 text-(--text-label) text-fg-subtle">{props.tag}</Text>
            ) : null
          }
        </View>
        {() =>
          props.description ? (
            <Text
              class={`text-(--text-label) ${TONES[props.tone ?? "default"]}`}
              {...(props.descriptionTestID !== undefined && { testID: props.descriptionTestID })}
            >
              {props.description}
            </Text>
          ) : null
        }
        {props.detail}
      </View>
      {() =>
        props.value ? (
          <Text
            class={`shrink-0 ${props.dense ? "text-(--text-label)" : "text-(--text-body)"} ${TONES[props.valueTone ?? "default"]}`}
          >
            {props.value}
          </Text>
        ) : null
      }
      {props.children}
      {() =>
        props.chevron ? (
          <Icon
            name={props.chevron === "open" ? "chevron-down" : "chevron-right"}
            size="xs"
            tone="subtle"
          />
        ) : null
      }
    </>
  );
  const press = props.onPress;
  if (press) {
    // Under the pointer the row has a fill, so its line goes, and it covers the line of the next row.
    return (
      <View
        class={`-mb-px pb-px ${SETTINGS_ROW_LINE} hover:z-10 hover:border-transparent hover:bg-surface-pane`}
      >
        <NshButton
          class={`-mt-px -mx-2 px-2 flex-row items-center gap-3.5 rounded-(--radius-inner) cursor-default hover:bg-fill-hover active:bg-fill-selected ${FOCUS} ${height()}`}
          accessibilityLabel={props.value ? `${props.title}, ${props.value}` : props.title}
          {...(props.chevron !== undefined &&
            props.chevron !== "page" && {
              accessibilityState: { expanded: props.chevron === "open" },
            })}
          {...(props.testID !== undefined && { testID: props.testID })}
          onPress={() => press()}
        >
          {content()}
        </NshButton>
      </View>
    );
  }
  return (
    <View
      class={`flex-row items-center gap-3.5 ${SETTINGS_ROW_LINE} ${height()}`}
      {...(props.role !== undefined && { role: props.role })}
      {...(props.testID !== undefined && { testID: props.testID })}
    >
      {content()}
    </View>
  );
}

export interface SettingsSwitchProps {
  checked: boolean;
  disabled?: boolean;
  accessibilityLabel: string;
  testID?: string;
  onChange: (checked: boolean) => void;
}

export function SettingsSwitch(props: SettingsSwitchProps) {
  return (
    <Switch
      checked={props.checked}
      disabled={props.disabled ?? false}
      accessibilityLabel={props.accessibilityLabel}
      class={`shrink-0 rounded-(--radius-capsule) cursor-default disabled:opacity-40 ${FOCUS}`}
      trackClass="w-[32px] h-[18px] p-0.5 rounded-(--radius-capsule) bg-fill-switch-off checked:bg-fill-switch-on"
      thumbClass="w-3.5 h-3.5 rounded-(--radius-capsule) bg-fill-switch-thumb checked:translate-x-3.5"
      {...(props.testID !== undefined && { testID: props.testID })}
      onChange={(event) => props.onChange(event.checked)}
    />
  );
}

export interface SettingsSliderProps {
  value: number;
  min: number;
  max: number;
  accessibilityLabel: string;
  testID?: string;
  onChange: (value: number) => void;
}

/** Whole steps. The row shows the number, since the track does not. */
export function SettingsSlider(props: SettingsSliderProps) {
  return (
    <Slider
      value={props.value}
      min={props.min}
      max={props.max}
      step={1}
      accessibilityLabel={props.accessibilityLabel}
      class="w-[150px] shrink-0"
      trackClass="h-[18px] justify-center"
      indicatorClass="h-1 rounded-(--radius-capsule) bg-fill-strong"
      rangeClass="rounded-(--radius-capsule) bg-transparent"
      thumbClass={`w-4 h-4 rounded-(--radius-capsule) bg-fill-switch-thumb border-[0.5px] border-line shadow-sm ${FOCUS}`}
      {...(props.testID !== undefined && { testID: props.testID })}
      onChange={({ value }) => {
        const next = typeof value === "number" ? value : value[1];
        if (next !== props.value) props.onChange(next);
      }}
    />
  );
}

export interface SettingsFieldProps {
  label: string;
  /** Quiet word at the end of the label line, such as "Optional". */
  note?: string;
  helper?: string | undefined;
  error?: string | undefined;
  errorTestID?: string;
  /** In a dialog, the label sits closer to its control. */
  tight?: boolean;
  class?: string;
  children?: JSX.Element;
}

/** Visible label above a control, helper below. An error replaces the helper. */
export function SettingsField(props: SettingsFieldProps) {
  return (
    <View class={`flex-col gap-1.5 ${props.class ?? ""}`}>
      <View class={`flex-row justify-between ${props.tight ? "" : "mb-1"}`}>
        <Text class="text-(--text-label) leading-[16px] font-medium text-fg-muted">
          {props.label}
        </Text>
        {props.note !== undefined ? (
          <Text class="text-(--text-label) text-fg-subtle">{props.note}</Text>
        ) : null}
      </View>
      {props.children}
      {() =>
        props.error ? (
          <Text
            role="alert"
            class="text-(--text-label) leading-[16px] text-danger"
            {...(props.errorTestID !== undefined && { testID: props.errorTestID })}
          >
            {props.error}
          </Text>
        ) : props.helper ? (
          <Text class="text-(--text-label) leading-[16px] text-fg-subtle">{props.helper}</Text>
        ) : null
      }
    </View>
  );
}

export type SettingsInputProps = Omit<InputProps, "class" | "accessibilityLabel"> & {
  readonly accessibilityLabel: string;
  readonly mono?: boolean;
  readonly icon?: IconName;
  /** A button at the end, inside the field. */
  readonly end?: JSX.Element;
};

export function SettingsInput(props: SettingsInputProps) {
  return (
    <View class="relative w-full h-9 justify-center">
      <Input
        {...props}
        class={`w-full h-9 rounded-(--radius-row) border border-line-well bg-fill-faint text-fg disabled:opacity-45 focus:border-transparent focus:outline-2 focus:-outline-offset-2 focus:outline-line-focus ${props.icon ? "pl-9" : "pl-3"} ${props.end ? "pr-16" : "pr-3"} ${props.mono ? "font-mono text-(--text-label)" : "text-(--text-body)"}`}
      />
      {props.icon ? (
        <Icon name={props.icon} size="sm" tone="subtle" class="absolute left-3" />
      ) : null}
      {props.end ? <View class="absolute right-1">{props.end}</View> : null}
    </View>
  );
}

export interface SettingsMenuButtonProps {
  /** The current value. An icon button with no value shows dots. */
  label?: string;
  accessibilityLabel: string;
  menuId: string;
  items: () => readonly DesktopMenuEntry[];
  disabled?: boolean;
  testID?: string;
}

/** Current value with up-and-down arrows, or dots for rare things. The choices are a native menu. */
export function SettingsMenuButton(props: SettingsMenuButtonProps) {
  return (
    <NshButton
      class={`shrink-0 -mr-[9px] px-[9px] flex-row items-center gap-1.5 text-(--text-body) text-fg-muted cursor-default select-none disabled:opacity-45 ${FOCUS} ${PLAIN}`}
      disabled={props.disabled ?? false}
      accessibilityLabel={props.accessibilityLabel}
      {...(props.testID !== undefined && { testID: props.testID })}
      onPress={() => void popupMenu(props.items(), { menuId: props.menuId })}
    >
      {props.label === undefined ? (
        <Icon name="more-horizontal" size="md" tone="subtle" />
      ) : (
        <>
          <Text class="shrink select-none">{props.label}</Text>
          <Icon name="chevrons-up-down" size="xs" tone="muted" />
        </>
      )}
    </NshButton>
  );
}

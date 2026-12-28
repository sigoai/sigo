import { type JSX, Text, split } from "nsh";
import { Button as NshButton, Checkbox, Radio, RadioGroup } from "nsh/base";

import type { IconName } from "./icon-catalog.ts";
import { Icon } from "./Icon.tsx";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-line-focus";

export interface Choice<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean;
  readonly testID?: string;
}

/** A few choices, all shown at once (rule D7). With a mark they are tiles, three in a row, else 36px words. */
export function Choices<T extends string>(props: {
  readonly label: string;
  readonly options: readonly Choice<T>[];
  readonly value: T;
  readonly mark?: (option: Choice<T>) => JSX.Element;
  readonly onChange: (value: T) => void;
}) {
  const shape = props.mark
    ? "flex-col gap-2 px-1 pt-3.5 pb-3 rounded-(--radius-card)"
    : "h-9 justify-center rounded-(--radius-row)";
  return (
    <RadioGroup
      // Rows of tiles take all four arrow keys.
      axis={props.mark ? null : "horizontal"}
      accessibilityLabel={props.label}
      class={`gap-1 ${props.mark ? "grid grid-cols-3 -mx-1" : "flex-row"}`}
    >
      <Each of={props.options} key={(option) => option.value}>
        {(option) => {
          const on = () => props.value === option().value;
          const tone = () =>
            option().disabled ? "text-fg-disabled" : on() ? "text-fg font-medium" : "text-fg-muted";
          return (
            <Radio
              checked={on()}
              disabled={option().disabled ?? false}
              accessibilityLabel={option().label}
              testID={option().testID ?? option().value}
              class={`flex-1 min-w-0 items-center corner-squircle cursor-default select-none ${shape} ${FOCUS} ${on() ? "bg-fill-selected" : option().disabled ? "" : "hover:bg-fill-hover"}`}
              onChange={() => props.onChange(option().value)}
            >
              {props.mark?.(option())}
              <Text
                class={`${props.mark ? "text-(--text-label) leading-[16px]" : "text-(--text-body)"} ${tone()} select-none`}
              >
                {option().label}
              </Text>
            </Radio>
          );
        }}
      </Each>
    </RadioGroup>
  );
}

/** One of a few things that each have a mark, such as Bots. A row for each, 36px high. */
export function RowChoices<T extends { readonly id: string; readonly name: string }>(props: {
  readonly label: string;
  readonly options: readonly T[];
  readonly value: string;
  readonly mark: (option: T) => JSX.Element;
  readonly onChange: (id: string) => void;
}) {
  return (
    <RadioGroup
      axis="vertical"
      accessibilityLabel={props.label}
      class="mt-4 -mx-2.5 flex-col gap-0.5"
    >
      <Each of={props.options} key={(option) => option.id}>
        {(option) => {
          const on = () => props.value === option().id;
          return (
            <Radio
              checked={on()}
              accessibilityLabel={option().name}
              testID={`choice-${option().id}`}
              class={`h-9 px-2.5 flex-row items-center gap-2.5 rounded-(--radius-row) corner-squircle cursor-default select-none ${FOCUS} ${on() ? "bg-fill-selected" : "hover:bg-fill-hover"}`}
              onChange={() => props.onChange(option().id)}
            >
              {props.mark(option())}
              <Text class="flex-1 min-w-0 truncate text-(--text-body) text-fg select-none">
                {option().name}
              </Text>
              {() => (on() ? <Icon name="check" size="md" /> : null)}
            </Radio>
          );
        }}
      </Each>
    </RadioGroup>
  );
}

/** A field whose value comes from a menu: looks like `SettingsInput`, opens on a press. */
export function MenuField(props: {
  readonly icon: IconName;
  readonly value: string;
  /** Quiet words after the value, such as the computer it is on. */
  readonly detail?: string | undefined;
  readonly accessibilityLabel: string;
  readonly testID?: string;
  readonly onPress: () => void;
}) {
  const [passed] = split(props, ["testID"]);
  return (
    <NshButton
      class={`h-9 w-full flex-row items-center gap-2 px-3 rounded-(--radius-row) bg-fill-faint border border-line-well cursor-default select-none hover:bg-fill-hover ${FOCUS}`}
      accessibilityLabel={props.accessibilityLabel}
      {...passed}
      onPress={() => props.onPress()}
    >
      <Icon name={props.icon} size="md" tone="muted" />
      <Text class="text-(--text-body) font-medium text-fg select-none">{props.value}</Text>
      <Text class="flex-1 min-w-0 text-(--text-body) text-fg-subtle truncate select-none">
        {props.detail ?? ""}
      </Text>
      <Icon name="chevron-down" size="sm" tone="subtle" />
    </NshButton>
  );
}

/** Shows and hides what almost nobody changes. */
export function MoreButton(props: {
  readonly label: string;
  readonly open: boolean;
  readonly testID?: string;
  readonly onPress: () => void;
}) {
  const [passed] = split(props, ["testID"]);
  return (
    <NshButton
      class={`-ml-2 h-7 self-start flex-row items-center gap-1.5 pl-2 pr-2.5 rounded-(--radius-capsule) cursor-default select-none hover:bg-fill-hover active:bg-fill-selected ${FOCUS}`}
      accessibilityLabel={props.label}
      accessibilityState={{ expanded: props.open }}
      {...passed}
      onPress={() => props.onPress()}
    >
      <Icon name={props.open ? "chevron-down" : "chevron-right"} size="xs" tone="muted" />
      <Text class="text-(--text-label) text-fg-muted select-none">{props.label}</Text>
    </NshButton>
  );
}

/** A small checkbox and its words, for what a dialog remembers. */
export function CheckField(props: {
  readonly label: string;
  readonly checked: boolean;
  readonly testID?: string;
  readonly onChange: (checked: boolean) => void;
}) {
  const [passed] = split(props, ["testID"]);
  return (
    <Checkbox
      checked={props.checked}
      hitSlop={6}
      class={`-ml-1 p-1 flex-row items-center gap-2 rounded-(--radius-inner) cursor-default select-none ${FOCUS}`}
      indicatorClass="w-3.5 h-3.5 shrink-0 items-center justify-center rounded-[3px] corner-squircle border border-line-control checked:border-fill-primary checked:bg-fill-primary"
      indicator={() => (props.checked ? <Icon name="check" size="xs" tone="on-primary" /> : null)}
      {...passed}
      onChange={({ checked }) => props.onChange(checked)}
    >
      <Text class="text-(--text-label) leading-[16px] text-fg-muted select-none">
        {props.label}
      </Text>
    </Checkbox>
  );
}

import { Text, View, type ViewRef } from "nsh";

import { Popover, type SpaceIcon, SpaceMark, Tooltip } from "../ui/index.ts";
import { SPACE_COLORS, SPACE_SHAPES } from "./space-icons.ts";

interface Choice {
  readonly name: string;
  readonly icon: SpaceIcon;
  readonly chosen: boolean;
}

function Choices(props: {
  readonly label: string;
  readonly choices: readonly Choice[];
  readonly onPick: (icon: SpaceIcon) => void;
}) {
  return (
    <View class="flex-col gap-1">
      <Text class="text-(--text-caption) leading-[16px] font-medium text-fg-subtle select-none">
        {props.label}
      </Text>
      <View role="radiogroup" accessibilityLabel={props.label} class="flex-row">
        <Each of={props.choices} key={(choice) => choice.name}>
          {(choice) => (
            <View
              testID={`space-icon-${choice().name}`}
              role="radio"
              accessible
              focusable
              accessibilityLabel={choice().name}
              accessibilityState={{ checked: choice().chosen }}
              tooltip={<Tooltip>{choice().name}</Tooltip>}
              class={`w-7 h-7 items-center justify-center rounded-(--radius-inner) cursor-default focus-visible:outline-2 focus-visible:outline-line-focus ${choice().chosen ? "bg-fill-strong" : "hover:bg-fill-hover"}`}
              onPress={() => props.onPick(choice().icon)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") props.onPick(choice().icon);
              }}
            >
              <SpaceMark icon={choice().icon} />
            </View>
          )}
        </Each>
      </View>
    </View>
  );
}

/**
 * Color and dots of a Space (`DeskSidebarMenus.dc.html`, decision 0181). Sigo draws it, since a
 * native menu cannot show the marks side by side. A pick shows in the row at once, and the popover
 * stays open.
 */
export function SpaceIconPicker(props: {
  readonly name: string;
  readonly icon: SpaceIcon;
  readonly anchor: ViewRef;
  readonly onPick: (icon: SpaceIcon) => void;
  readonly onClose: () => void;
}) {
  return (
    <Popover
      open
      anchor={props.anchor}
      placement="bottom"
      align="start"
      offset={4}
      class="w-[248px] px-3 pt-2.5 pb-3"
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
    >
      <View
        testID="space-icon-picker"
        role="group"
        accessibilityLabel={`Icon of ${props.name}`}
        class="flex-col gap-1.5"
      >
        <Choices
          label="Color"
          choices={SPACE_COLORS.map(({ value, name }) => ({
            name,
            icon: { color: value, shape: props.icon.shape },
            chosen: props.icon.color === value,
          }))}
          onPick={props.onPick}
        />
        <Choices
          label="Dots"
          choices={SPACE_SHAPES.map(({ value, name }) => ({
            name,
            icon: { color: props.icon.color, shape: value },
            chosen: props.icon.shape === value,
          }))}
          onPick={props.onPick}
        />
      </View>
    </Popover>
  );
}

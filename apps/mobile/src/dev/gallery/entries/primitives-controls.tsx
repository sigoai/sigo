// Gallery: interactive primitives (buttons, inputs, toggles, tabs, sorting).
import { useState } from "react";
import { View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import {
  Button,
  CardButton,
  Checkbox,
  Chip,
  DropButton,
  GlassIconButton,
  HeaderCapsuleButton,
  Icon,
  IconButton,
  Input,
  KeyCap,
  LineTabs,
  PillTabs,
  Segmented,
  SortControl,
  SortHeader,
  TimePicker,
  Toggle,
  type SortDirection,
} from "../../../ui/index.ts";
import { FILTER_OPTIONS, KEY_LABELS, noop, type FilterValue } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

const BUTTON_VARIANTS = [
  "accent",
  "primary",
  "secondary",
  "outline",
  "ghost",
  "link",
  "destructive",
] as const;

function ToggleDemo({ initial, disabled }: { initial: boolean; disabled?: boolean }) {
  const [on, setOn] = useState(initial);
  return (
    <Toggle
      on={on}
      onChange={setOn}
      accessibilityLabel="Notifications"
      {...(disabled === true && { disabled })}
    />
  );
}

function SegmentedDemo({ small }: { small: boolean }) {
  const [value, setValue] = useState<FilterValue>("all");
  return <Segmented options={FILTER_OPTIONS} value={value} onChange={setValue} small={small} />;
}

function LineTabsDemo({ size }: { size: "sm" | "md" | "lg" }) {
  const [value, setValue] = useState<FilterValue>("attention");
  return <LineTabs options={FILTER_OPTIONS} value={value} onChange={setValue} size={size} />;
}

function PillTabsDemo({ variant }: { variant: "fill" | "solid" }) {
  const [value, setValue] = useState<FilterValue>("active");
  return <PillTabs options={FILTER_OPTIONS} value={value} onChange={setValue} variant={variant} />;
}

function SortControlDemo() {
  const [direction, setDirection] = useState<SortDirection>("desc");
  return (
    <SortControl
      label="Recent activity"
      direction={direction}
      onPressLabel={noop}
      onToggleDirection={() => setDirection((current) => (current === "asc" ? "desc" : "asc"))}
      testID="gallery-sort-control"
    />
  );
}

function TimePickerDemo() {
  const [value, setValue] = useState(() => new Date(2026, 10, 27, 22, 30));
  return (
    <TimePicker
      value={value}
      onChange={setValue}
      accessibilityLabel="Reminder time"
      minuteInterval={5}
    />
  );
}

function InputDemo({ initial, editable }: { initial: string; editable: boolean }) {
  const [value, setValue] = useState(initial);
  return (
    <Input
      accessibilityLabel="Computer name"
      placeholder="Name this computer"
      value={value}
      onChangeText={setValue}
      editable={editable}
    />
  );
}

function IconDemo() {
  const colors = useThemeColors();
  return (
    <View className="flex-row gap-3">
      <Icon name="terminal-outline" size={22} color={colors.fg} />
      <Icon name="checkmark-circle" size={22} color={colors.statusDone} />
      <Icon name="alert-circle" size={22} color={colors.statusAttention} />
      <Icon name="close-circle-outline" size={22} color={colors.danger} />
    </View>
  );
}

export const primitiveControlEntries: readonly GalleryEntry[] = [
  {
    component: "Button",
    states: [
      ...BUTTON_VARIANTS.map((variant) => ({
        label: `variant=${variant}`,
        render: () => (
          <Button variant={variant} onPress={noop}>
            Continue
          </Button>
        ),
      })),
      {
        label: "size=small / regular / large",
        render: () => (
          <View className="gap-2">
            <Button size="small" variant="secondary" onPress={noop}>
              Small
            </Button>
            <Button size="regular" variant="secondary" onPress={noop}>
              Regular
            </Button>
            <Button size="large" variant="secondary" onPress={noop}>
              Large
            </Button>
          </View>
        ),
      },
      {
        label: "Icons + subtitle",
        render: () => (
          <Button
            leftIcon="add"
            rightIcon="chevron-forward"
            sub="Requires computer online"
            onPress={noop}
          >
            New terminal
          </Button>
        ),
      },
      {
        label: "disabled / loading",
        render: () => (
          <View className="gap-2">
            <Button disabled onPress={noop}>
              Unavailable
            </Button>
            <Button loading onPress={noop}>
              Submitting
            </Button>
          </View>
        ),
      },
    ],
  },
  {
    component: "CardButton",
    states: [
      {
        label: "size=md",
        render: () => <CardButton label="Add computer" icon="add" onPress={noop} />,
      },
      {
        label: "size=sm",
        render: () => <CardButton label="Copy link" icon="copy-outline" size="sm" onPress={noop} />,
      },
      {
        label: "tone=destructive",
        render: () => (
          <CardButton
            label="Remove device"
            icon="trash-outline"
            tone="destructive"
            onPress={noop}
          />
        ),
      },
      {
        label: "disabled / loading",
        render: () => (
          <View className="gap-2">
            <CardButton label="Unavailable" onPress={noop} disabled />
            <CardButton label="Working" onPress={noop} loading />
          </View>
        ),
      },
    ],
  },
  {
    component: "Checkbox",
    states: [
      {
        label: "checked × size",
        render: () => (
          <View className="flex-row gap-4">
            <Checkbox checked={false} />
            <Checkbox checked />
            <Checkbox checked={false} size="sm" />
            <Checkbox checked size="sm" />
          </View>
        ),
      },
    ],
  },
  {
    component: "Chip",
    states: [
      {
        label: "variant=filter, on / off",
        render: () => (
          <View className="flex-row flex-wrap gap-2">
            <Chip on onPress={noop}>
              Needs you
            </Chip>
            <Chip on={false} onPress={noop}>
              Done
            </Chip>
          </View>
        ),
      },
      {
        label: "variant=suggestion + icon",
        render: () => (
          <View className="flex-row flex-wrap gap-2">
            <Chip variant="suggestion" leftIcon="flash-outline" onPress={noop}>
              Approve
            </Chip>
            <Chip variant="suggestion" rightIcon="chevron-down" onPress={noop}>
              More
            </Chip>
          </View>
        ),
      },
      {
        label: "disabled",
        render: () => (
          <Chip disabled onPress={noop}>
            Unavailable
          </Chip>
        ),
      },
    ],
  },
  {
    component: "DropButton",
    states: [
      {
        label: "Default / grow truncation",
        render: () => (
          <View className="flex-row gap-2">
            <DropButton
              label="All"
              onPress={noop}
              testID="gallery-drop"
              accessibilityLabel="Filter"
            />
            <DropButton
              label="A very long filter label that truncates cleanly"
              grow
              onPress={noop}
              testID="gallery-drop-grow"
              accessibilityLabel="Filter"
            />
          </View>
        ),
      },
    ],
  },
  {
    component: "GlassIconButton",
    states: [
      {
        label: "variant=glass / prominent / disabled",
        render: () => (
          <View className="flex-row gap-3">
            <GlassIconButton name="close" accessibilityLabel="Close" onPress={noop} />
            <GlassIconButton
              name="arrow-up"
              variant="prominent"
              accessibilityLabel="Send"
              onPress={noop}
            />
            <GlassIconButton name="add" accessibilityLabel="New" onPress={noop} disabled />
          </View>
        ),
      },
    ],
  },
  {
    component: "HeaderCapsuleButton",
    states: [
      {
        label: "Default",
        render: () => (
          <HeaderCapsuleButton accessibilityLabel="Select computer" onPress={noop}>
            <Button variant="link" size="small" onPress={noop}>
              MacBook Pro
            </Button>
          </HeaderCapsuleButton>
        ),
      },
    ],
  },
  {
    component: "IconButton",
    states: [
      {
        label: "tone × active × badge × disabled",
        render: () => (
          <View className="flex-row gap-3">
            <IconButton name="search" accessibilityLabel="Search" onPress={noop} />
            <IconButton
              name="options-outline"
              tone="strong"
              accessibilityLabel="Filter"
              onPress={noop}
            />
            <IconButton
              name="notifications-outline"
              active
              badge
              accessibilityLabel="Notifications"
            />
            <IconButton name="trash-outline" disabled accessibilityLabel="Delete" onPress={noop} />
          </View>
        ),
      },
    ],
  },
  { component: "Icon", states: [{ label: "Glyphs × semantic tones", render: () => <IconDemo /> }] },
  {
    component: "Input",
    states: [
      { label: "Empty (placeholder)", render: () => <InputDemo initial="" editable /> },
      { label: "Filled", render: () => <InputDemo initial="MacBook Pro" editable /> },
      { label: "Non-editable", render: () => <InputDemo initial="MacBook Pro" editable={false} /> },
    ],
  },
  {
    component: "KeyCap",
    states: [
      {
        label: "Default / active / disabled",
        render: () => (
          <View className="flex-row gap-2">
            <KeyCap label={KEY_LABELS[0]} onPress={noop} />
            <KeyCap label={KEY_LABELS[1]} active onPress={noop} />
            <KeyCap label={KEY_LABELS[2]} disabled onPress={noop} />
          </View>
        ),
      },
    ],
  },
  {
    component: "LineTabs",
    states: [
      { label: "size=sm", render: () => <LineTabsDemo size="sm" /> },
      { label: "size=md", render: () => <LineTabsDemo size="md" /> },
      { label: "size=lg", render: () => <LineTabsDemo size="lg" /> },
    ],
  },
  {
    component: "PillTabs",
    states: [
      { label: "variant=fill", render: () => <PillTabsDemo variant="fill" /> },
      { label: "variant=solid", render: () => <PillTabsDemo variant="solid" /> },
    ],
  },
  {
    component: "Segmented",
    states: [
      { label: "Regular", render: () => <SegmentedDemo small={false} /> },
      { label: "small", render: () => <SegmentedDemo small /> },
    ],
  },
  {
    component: "SortControl",
    states: [{ label: "Toggleable direction", render: () => <SortControlDemo /> }],
  },
  {
    component: "SortHeader",
    states: [
      {
        label: "asc / desc / unsorted",
        render: () => (
          <View className="flex-row justify-between">
            <SortHeader label="Name" direction="asc" onPress={noop} testID="gallery-sort-asc" />
            <SortHeader label="Time" direction="desc" onPress={noop} testID="gallery-sort-desc" />
            <SortHeader
              label="Status"
              direction={null}
              size="xs"
              align="end"
              onPress={noop}
              testID="gallery-sort-none"
            />
          </View>
        ),
      },
    ],
  },
  {
    component: "TimePicker",
    states: [{ label: "22:30, 5-min step", render: () => <TimePickerDemo /> }],
  },
  {
    component: "Toggle",
    states: [
      { label: "off", render: () => <ToggleDemo initial={false} /> },
      { label: "on", render: () => <ToggleDemo initial /> },
      { label: "disabled", render: () => <ToggleDemo initial disabled /> },
    ],
  },
];

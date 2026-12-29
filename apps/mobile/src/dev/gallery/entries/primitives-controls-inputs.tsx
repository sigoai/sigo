// Gallery: input, tab, sort, and picker primitives.
import { View } from "react-native";

import { KeyCap, SortHeader } from "../../../ui/index.ts";
import { KEY_LABELS, noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import {
  IconDemo,
  InputDemo,
  LineTabsDemo,
  PillTabsDemo,
  SegmentedDemo,
  SegmentedIconsDemo,
  SliderDemo,
  SortControlDemo,
  TimePickerDemo,
  ToggleDemo,
} from "./primitives-controls-demos.tsx";

export const primitiveInputEntries: readonly GalleryEntry[] = [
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
      { label: "With icons", render: () => <SegmentedIconsDemo /> },
    ],
  },
  { component: "Slider", states: [{ label: "13 of 10 to 20", render: () => <SliderDemo /> }] },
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

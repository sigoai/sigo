// Gallery: button and selection primitives.
import { View } from "react-native";

import {
  Button,
  CardButton,
  Checkbox,
  Chip,
  DropButton,
  GlassIconButton,
  HeaderCapsuleButton,
  IconButton,
} from "../../../ui/index.ts";
import { noop } from "../fixtures.ts";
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

export const primitiveButtonEntries: readonly GalleryEntry[] = [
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
];

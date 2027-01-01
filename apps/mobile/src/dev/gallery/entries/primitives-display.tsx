// Gallery: display primitives (cards, rows, status indicators, skeletons, QR codes).
import { useState } from "react";
import { Text, View } from "react-native";

import {
  BotAvatar,
  Button,
  Card,
  Divider,
  FieldError,
  GlassBackdrop,
  GridCell,
  IconHero,
  Inset,
  KeyedFadeIn,
  ListEmpty,
  QrCard,
  Row,
  SectionTitle,
  Skeleton,
  SkeletonBlocks,
  InitialTile,
  Spinner,
  StatusDot,
  StatusLabel,
  Tag,
  UnreadTitle,
  type Status,
} from "../../../ui/index.ts";
import { noop, QR_VALUE, SPACE_NAMES } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

const STATUSES: readonly Status[] = ["attention", "active", "done", "idle"];
const TAG_TONES = ["neutral", "accent", "success", "warning", "destructive"] as const;
const HERO_TONES = ["success", "destructive", "accent", "warning", "neutral"] as const;

function KeyedFadeInDemo() {
  const [index, setIndex] = useState(0);
  const name = SPACE_NAMES[index % SPACE_NAMES.length] ?? "";
  return (
    <View className="gap-2">
      <KeyedFadeIn contentKey={name}>
        <Text className="text-title text-fg">{name}</Text>
      </KeyedFadeIn>
      <Button size="small" variant="secondary" onPress={() => setIndex((value) => value + 1)}>
        Next
      </Button>
    </View>
  );
}

function CardBody({ title }: { title: string }) {
  return <Text className="text-body text-fg">{title}</Text>;
}

export const primitiveDisplayEntries: readonly GalleryEntry[] = [
  {
    component: "BotAvatar",
    states: [
      {
        label: "tones 1..5 + muted",
        render: () => (
          <View className="flex-row items-center gap-3">
            <BotAvatar seed={1} tone={1} size="md" />
            <BotAvatar seed={2} tone={2} size="md" />
            <BotAvatar seed={3} tone={3} size="md" />
            <BotAvatar seed={4} tone={4} size="md" />
            <BotAvatar seed={5} tone={5} size="md" muted />
          </View>
        ),
      },
      {
        label: "working",
        render: () => (
          <View className="flex-row items-center gap-3">
            <BotAvatar seed={1} tone={1} size="bar" working />
            <BotAvatar seed={3} tone={3} size="md" working row={1} />
            <BotAvatar seed={5} tone={5} size="md" muted working />
          </View>
        ),
      },
      {
        label: "sizes xs / sm / md / lg",
        render: () => (
          <View className="flex-row items-center gap-3">
            <BotAvatar seed={1} tone={1} size="xs" />
            <BotAvatar seed={1} tone={1} size="sm" />
            <BotAvatar seed={1} tone={1} size="bar" />
            <BotAvatar seed={1} tone={1} size="md" />
            <BotAvatar seed={1} tone={1} size="lg" />
          </View>
        ),
      },
    ],
  },
  {
    component: "Card",
    states: [
      {
        label: "Default",
        render: () => (
          <Card>
            <CardBody title="herdbeat · 3 terminals" />
          </Card>
        ),
      },
      {
        label: "selected",
        render: () => (
          <Card selected onPress={noop}>
            <CardBody title="Selected card" />
          </Card>
        ),
      },
      {
        label: "pad=sm, radius=grouped",
        render: () => (
          <Card pad="sm" radius="grouped">
            <CardBody title="Grouped card" />
          </Card>
        ),
      },
      {
        label: "disabled / loading",
        render: () => (
          <View className="gap-2">
            <Card disabled onPress={noop}>
              <CardBody title="Unavailable" />
            </Card>
            <Card loading onPress={noop}>
              <CardBody title="Loading" />
            </Card>
          </View>
        ),
      },
    ],
  },
  {
    component: "Divider",
    states: [
      {
        label: "horizontal / vertical",
        render: () => (
          <View className="gap-3">
            <Divider />
            <View className="h-6 flex-row items-center gap-3">
              <Text className="text-body text-fg">Left</Text>
              <Divider orientation="vertical" />
              <Text className="text-body text-fg">Right</Text>
            </View>
          </View>
        ),
      },
    ],
  },
  {
    component: "FieldError",
    states: [
      { label: "size=sm", render: () => <FieldError size="sm">Name cannot be empty.</FieldError> },
      { label: "size=md", render: () => <FieldError>Unable to reach this address.</FieldError> },
      {
        label: "size=lg, centered",
        render: () => (
          <FieldError size="lg" centered>
            Link expired. Scan the QR code again.
          </FieldError>
        ),
      },
    ],
  },
  {
    component: "GlassBackdrop",
    states: (["capsule", "circle"] as const).map((shape) => ({
      label: `shape=${shape}`,
      render: () => (
        <View className={shape === "circle" ? "h-12 w-12" : "h-12 w-40"}>
          <GlassBackdrop shape={shape} />
        </View>
      ),
    })),
  },
  {
    component: "GridCell",
    states: [
      {
        label: "tone × align",
        render: () => (
          <View className="flex-row gap-4">
            <GridCell label="Terminals" value="3" />
            <GridCell label="Needs you" value="1" tone="warning" />
            <GridCell label="Done" value="12" tone="success" align="right" />
          </View>
        ),
      },
    ],
  },
  {
    component: "IconHero",
    states: HERO_TONES.map((tone) => ({
      label: `tone=${tone}`,
      render: () => (
        <IconHero
          icon="checkmark-circle"
          tone={tone}
          size={tone === "neutral" ? "sm" : "md"}
          title="Connected to computer"
          meta={<Tag tone="success">Online</Tag>}
        >
          MacBook Pro · just now
        </IconHero>
      ),
    })),
  },
  {
    component: "Inset",
    states: [
      {
        label: "Default",
        render: () => (
          <Inset>
            <Text className="text-body text-fg">Content indented to page gutters.</Text>
          </Inset>
        ),
      },
    ],
  },
  {
    component: "KeyedFadeIn",
    states: [{ label: "Fade in on key change", render: () => <KeyedFadeInDemo /> }],
  },
  {
    component: "ListEmpty",
    states: [{ label: "Default", render: () => <ListEmpty text="No terminals yet." /> }],
  },
  {
    component: "QrCard",
    states: [
      { label: "size=sm", render: () => <QrCard value={QR_VALUE} size="sm" /> },
      { label: "size=md", render: () => <QrCard value={QR_VALUE} /> },
      { label: "size=lg", render: () => <QrCard value={QR_VALUE} size="lg" /> },
    ],
  },
  {
    component: "Row",
    states: [
      {
        label: "size × tone",
        render: () => (
          <View>
            <Row label="Computer" value="MacBook Pro" size="lg" divider />
            <Row label="Status" value="Online" tone="success" divider />
            <Row label="Latency" value="42 ms" size="sm" tone="warning" divider />
            <Row label="Error" value="Unreachable" size="xs" tone="destructive" />
          </View>
        ),
      },
      {
        label: "sub / chevron / infoHint",
        render: () => (
          <Row
            label="Relay"
            value="relay.example.com"
            sub="End-to-end encrypted"
            chevron
            infoHint="The relay forwards only ciphertext."
            onPress={noop}
          />
        ),
      },
    ],
  },
  {
    component: "SectionTitle",
    states: [{ label: "Default", render: () => <SectionTitle>Computers</SectionTitle> }],
  },
  {
    component: "Skeleton",
    states: [
      {
        label: "animated / static",
        render: () => (
          <View className="gap-2">
            <Skeleton className="h-4 w-40 rounded-md" />
            <Skeleton className="h-4 w-24 rounded-md" animated={false} />
          </View>
        ),
      },
    ],
  },
  {
    component: "SkeletonBlocks",
    states: [
      {
        label: "Grouped",
        render: () => (
          <SkeletonBlocks className="gap-2">
            <Skeleton className="h-[58px] w-full rounded-card" />
            <Skeleton className="h-[58px] w-full rounded-card" />
          </SkeletonBlocks>
        ),
      },
    ],
  },
  {
    component: "InitialTile",
    states: [
      {
        label: "tone=1..4",
        render: () => (
          <View className="flex-row gap-3">
            <InitialTile letter="H" tone={1} />
            <InitialTile letter="S" tone={2} />
            <InitialTile letter="R" tone={3} />
            <InitialTile letter="N" tone={4} />
          </View>
        ),
      },
    ],
  },
  {
    component: "Spinner",
    states: [
      {
        label: "tone=accent / neutral",
        render: () => (
          <View className="flex-row gap-4">
            <Spinner accessibilityLabel="Loading" />
            <Spinner tone="neutral" accessibilityLabel="Loading" />
          </View>
        ),
      },
    ],
  },
  {
    component: "StatusDot",
    states: [
      {
        label: "Four states × size",
        render: () => (
          <View className="flex-row items-center gap-3">
            {STATUSES.map((status) => (
              <StatusDot key={status} status={status} />
            ))}
            {STATUSES.map((status) => (
              <StatusDot key={`sm-${status}`} status={status} size="sm" />
            ))}
          </View>
        ),
      },
    ],
  },
  {
    component: "StatusLabel",
    states: [
      {
        label: "Four states",
        render: () => (
          <View className="gap-1">
            {STATUSES.map((status) => (
              <StatusLabel key={status} status={status} />
            ))}
          </View>
        ),
      },
    ],
  },
  {
    component: "Tag",
    states: [
      {
        label: "Five tones",
        render: () => (
          <View className="flex-row flex-wrap gap-2">
            {TAG_TONES.map((tone) => (
              <Tag key={tone} tone={tone}>
                {tone}
              </Tag>
            ))}
          </View>
        ),
      },
    ],
  },
  {
    component: "UnreadTitle",
    states: [
      {
        label: "Unread / read",
        render: () => (
          <View className="gap-1">
            <UnreadTitle unread className="text-body">
              herdbeat needs your approval
            </UnreadTitle>
            <UnreadTitle unread={false} className="text-body">
              sigo-web done
            </UnreadTitle>
          </View>
        ),
      },
    ],
  },
];

// Gallery: who does the work and what they are doing (boards MarkIcon, SpaceMark and StateMark).
import { View } from "react-native";

import {
  AgentMark,
  ConnectorMark,
  EmptyArt,
  GoogleMark,
  PersonMark,
  SpaceMark,
  StateMark,
  TabLight,
} from "../../../ui/index.ts";
import type { GalleryEntry } from "../gallery-types.ts";

const AGENTS = [
  "claude",
  "codex",
  "agy",
  "kiro",
  "cursor",
  "gemini",
  "opencode",
  "pi",
  null,
] as const;

/** The states of the board, and the `mark` of the catalog. A server that was added by URL has none. */
const SERVICES = [
  ["github", "github"],
  ["linear", "linear"],
  ["sentry", "sentry"],
  ["notion", "notion"],
  ["vercel", "vercel"],
  ["cloudflare", "cloudflare"],
  ["url", undefined],
] as const;

/** The Spaces of the board, in the order of its sidebar. */
const SPACES = [
  "sigo",
  "edgex-web",
  "acme-app",
  "explainers",
  "media",
  "service-api",
  "relay",
] as const;

export const primitiveMarkEntries: readonly GalleryEntry[] = [
  {
    component: "AgentMark",
    states: [
      {
        label: "agents + terminal",
        render: () => (
          <View className="flex-row flex-wrap items-center gap-3">
            {AGENTS.map((agent) => (
              <AgentMark key={agent ?? "terminal"} agent={agent} />
            ))}
          </View>
        ),
      },
      {
        label: "quiet",
        render: () => (
          <View className="flex-row items-center gap-3">
            <AgentMark agent="claude" quiet />
            <AgentMark agent="codex" quiet />
          </View>
        ),
      },
    ],
  },
  {
    component: "ConnectorMark",
    states: SERVICES.flatMap(([of, mark]) => [
      { label: `of=${of}`, render: () => <ConnectorMark mark={mark} /> },
      { label: `of=${of} quiet=true`, render: () => <ConnectorMark mark={mark} quiet /> },
    ]),
  },
  {
    component: "EmptyArt",
    states: [{ label: "shape=mark", render: () => <EmptyArt shape="mark" size={330} /> }],
  },
  {
    component: "GoogleMark",
    states: [{ label: "size=17", render: () => <GoogleMark /> }],
  },
  {
    component: "PersonMark",
    states: [
      { label: "letter", render: () => <PersonMark name="Leen" /> },
      { label: "size=80 raised=true", render: () => <PersonMark name="Leen" raised size={80} /> },
    ],
  },
  {
    component: "SpaceMark",
    states: SPACES.flatMap((space, index) => [
      { label: `space=${space}`, render: () => <SpaceMark index={index} size={24} /> },
      {
        label: `space=${space} quiet=true`,
        render: () => <SpaceMark index={index} quiet size={24} />,
      },
    ]),
  },
  {
    component: "StateMark",
    states: [
      { label: "state=needs", render: () => <StateMark state="needs" /> },
      { label: "state=working", render: () => <StateMark state="working" /> },
    ],
  },
  {
    component: "TabLight",
    states: [
      {
        label: "Over a card",
        render: () => (
          <View className="mt-4 h-20 self-stretch rounded-[28px] bg-surface-card">
            <TabLight />
          </View>
        ),
      },
    ],
  },
];

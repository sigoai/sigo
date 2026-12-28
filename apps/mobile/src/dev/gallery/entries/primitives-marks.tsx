// Gallery: who does the work and what they are doing (boards MarkIcon and StateMark).
import { View } from "react-native";

import { AgentMark, ConnectorMark, StateMark } from "../../../ui/index.ts";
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
    component: "StateMark",
    states: [
      { label: "state=needs", render: () => <StateMark state="needs" /> },
      { label: "state=working", render: () => <StateMark state="working" /> },
    ],
  },
];

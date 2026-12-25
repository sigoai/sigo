// Gallery: who does the work and what they are doing (boards MarkIcon and StateMark).
import { View } from "react-native";

import { AgentMark, StateMark } from "../../../ui/index.ts";
import type { GalleryEntry } from "../gallery-types.ts";

const AGENTS = ["claude", "codex", "agy", "kiro", "cursor", "gemini", "opencode", null] as const;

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
    component: "StateMark",
    states: [
      { label: "state=needs", render: () => <StateMark state="needs" /> },
      { label: "state=working", render: () => <StateMark state="working" /> },
    ],
  },
];

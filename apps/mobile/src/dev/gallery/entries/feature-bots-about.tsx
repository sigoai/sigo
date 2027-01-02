import type { BotDocument, BotSummary } from "@sigo/bots/contract";
import type { SkillSummary } from "@sigo/skills/contract";
import { skillsSummary } from "@sigo/skills/headless";
import { View } from "react-native";

import { BotHomeAbout } from "../../../bots/bot-home-about.tsx";
import { BotSkillList } from "../../../bots/bot-home-skills.tsx";
import { FIXED_NOW, noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

const IRIS: BotSummary = {
  id: "iris",
  ownerConversationId: "iris",
  ownerConversationScope: "main",
  environmentId: "gallery",
  name: "Iris",
  preset: "blank",
  avatar: { seed: 1, tone: 1 },
  responsibility: "",
  runtime: "local",
  agentDriver: "claude-code",
  status: "active",
  createdAt: FIXED_NOW,
  updatedAt: FIXED_NOW,
  lastActivityAt: FIXED_NOW,
  lastMessagePreview: "",
  lastMessageSeq: 0,
  readSeq: 0,
  unread: false,
  needsYouCount: 0,
  inProgressCount: 0,
  pausedAt: null,
  soulUpdatedAt: FIXED_NOW,
  soulUpdatedBy: "user",
  memoryUpdatedAt: FIXED_NOW,
  memoryUpdatedBy: "bot",
  memoryNoteCount: 14,
  autonomyLevel: "answer_for_me",
  guardrails: [],
};

const RULES: BotDocument = {
  kind: "soul",
  fileName: "SOUL.md",
  content:
    "Checkout and payments in acme-app\n- Never push to main\n- Run the checkout tests first",
  updatedAt: FIXED_NOW,
  updatedBy: "user",
  undoableChanges: [],
  undoneChanges: [],
};

const skill = (
  name: string,
  description: string,
  more: Partial<SkillSummary> = {},
): SkillSummary => ({
  id: name,
  slug: name.toLowerCase().replaceAll(" ", "-"),
  name,
  description,
  userAuthoredDescription: true,
  sourceKind: "user",
  trustStatus: "trusted",
  tainted: false,
  enabled: true,
  enabledForBot: true,
  inCatalog: true,
  activeVersionNumber: 1,
  versionCount: 1,
  referenceCount: 0,
  readOnly: false,
  createdAt: FIXED_NOW,
  updatedAt: FIXED_NOW,
  ...more,
});

const SKILLS = [
  skill("Sentry fix", "Fix an error and open a pull request"),
  skill("Pull request check", "Compare a pull request with its issue", { enabledForBot: false }),
  skill("Release notes", "Draft them from what was merged"),
];
const WAITING = skill("Team lint", "Lint like the team does", {
  sourceKind: "imported",
  trustStatus: "untrusted",
  tainted: true,
  userAuthoredDescription: false,
});

export const aboutGalleryEntries: readonly GalleryEntry[] = [
  {
    component: "BotHomeAbout",
    states: [
      {
        label: "state=about",
        render: () => (
          <BotHomeAbout
            bot={IRIS}
            documents={[RULES]}
            skills={skillsSummary(SKILLS)}
            routines="Weekdays at 9:00"
            onOpen={noop}
          />
        ),
      },
      {
        label: "state=new",
        render: () => (
          <BotHomeAbout
            bot={{ ...IRIS, memoryNoteCount: 0 }}
            documents={[]}
            routines="None"
            onOpen={noop}
          />
        ),
      },
      {
        label: "state=waits",
        render: () => (
          <BotHomeAbout
            bot={IRIS}
            documents={[RULES]}
            skills={skillsSummary([...SKILLS, WAITING])}
            routines="Weekdays at 9:00"
            onOpen={noop}
          />
        ),
      },
    ],
  },
  {
    component: "BotSkillList",
    states: [
      {
        label: "state=skills",
        render: () => (
          <View>
            <BotSkillList skills={[...SKILLS, WAITING]} onOpen={noop} />
          </View>
        ),
      },
    ],
  },
];

import { createBotConversationStore } from "@sigo/bots/client";
import { BOT_IDEAS, localTaskHome, type BotDocument } from "@sigo/bots/contract";
import type { BotActionTarget } from "@sigo/bots/headless";
// oxlint-disable-next-line sigo/no-test-doubles -- The Gallery is a development page; production bundles leave it out.
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import type { SkillDetail, SkillSummary } from "@sigo/skills/contract";
import { skillsSummary } from "@sigo/skills/headless";
import { createSigoQueryClient } from "@sigo/state/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";

import { BotAbout } from "../../features/bots/bot-about-view.tsx";
import { BotDocumentView } from "../../features/bots/bot-document-view.tsx";
import { LocalTasksView } from "../../features/bots/bot-home-tasks.tsx";
import { LocalTaskView } from "../../features/bots/local-task-view.tsx";
import { SkillList } from "../../features/skills/bot-skill-rows.tsx";
import { SkillDetailSurface } from "../../features/skills/skill-detail-surface.tsx";
import { skillDetail, skillSummary, skillVersion } from "../../features/skills/skill-fixtures.ts";
import { SkillImportForm } from "../../features/skills/skill-import-form.tsx";
import { BotIdeas, LocalTaskRows, NobodyMark, TaskSign } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GALLERY_NOW } from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";
import { OutsideGallery } from "./bot-outside.tsx";
import { BotPanelFrame } from "./bot-panel-frame.tsx";
import {
  COUPONS,
  FASTER,
  SAID,
  IRIS,
  NOT_STARTED,
  TASKS,
  WAITS_FOR_FILE,
  WITH_FILES,
  answersOf,
} from "./bot-tasks-fixtures.ts";

// DeskBotMaterials (decisions 0142, 0203 and 0255): the pages beside the conversation of a Bot, at the size of the card.
// `Settings` reads its rows from the computer, so the browser tests cover it.

const noop = () => undefined;
const NOW = GALLERY_NOW.getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const SOUL = `# Iris

Checkout engineer for zio-labs.

## Role
- Own checkout and payments in zio-web.
- Turn Linear issues into small PRs.
- Fix new checkout errors within a day.

## Rules
- Never push to main; open a PR.
- Ask before changing the DB schema.
- Run \`pnpm test checkout\` first.
- Keep PRs under 400 changed lines.`;

const MEMORY = `# Memory

## zio-web
- Use pnpm, never npm.
- Checkout lives in apps/checkout.
- Staging deploys from \`staging\`.
- e2e:payments is flaky; rerun once.`;

const DOCUMENTS: readonly BotDocument[] = [
  {
    kind: "soul",
    fileName: "SOUL.md",
    content: SOUL,
    updatedAt: NOW - 2 * HOUR,
    updatedBy: "user",
  },
  {
    kind: "memory",
    fileName: "MEMORY.md",
    content: MEMORY,
    updatedAt: NOW - 5 * MIN,
    updatedBy: "bot",
  },
];

const GALLERY_BOT = { environmentId: IRIS.environmentId, botId: IRIS.id };

/** Nothing is sent from here. */
const TARGET: BotActionTarget = {
  environmentId: IRIS.environmentId,
  environmentKey: "gallery",
  snapshots: {
    readPresence: async () => null,
    readConversation: async () => null,
    readArchivePage: async () => null,
  },
  rpc: createFakeRpcClient(({ method }) => {
    if (method !== "GetBotConversation")
      return Promise.reject(new Error("The Gallery has no computer."));
    return Promise.resolve({
      items: SAID.map((item) => Object.assign({ payloadJson: JSON.stringify(item) }, item)),
    });
  }),
};

const official = { sourceKind: "official", readOnly: true } as const;
const untrusted = {
  sourceKind: "imported",
  trustStatus: "untrusted",
  tainted: true,
  taintSource: "import:github.com/zio-labs/skills",
  userAuthoredDescription: false,
} as const;

const SKILLS = [
  skillSummary("issue-to-pr", { ...official, description: "Turn a Linear issue into a PR" }),
  skillSummary("sentry-hotfix", { ...official, description: "Fix a Sentry error and open a PR" }),
  skillSummary("pr-acceptance", {
    ...official,
    description: "Check a PR against its issue",
    enabledForBot: false,
  }),
  skillSummary("release-notes", { description: "Draft notes from merged PRs" }),
  skillSummary("checkout-perf", { description: "Profile checkout first paint" }),
  skillSummary("team-lint", { ...untrusted, createdAt: NOW - 2 * MIN }),
];

const TEAM_LINT_BODY = `# Team lint

1. Run pnpm lint:team --fix in
   each package you changed.
2. Commit the fixes on their own:
   "chore: team lint".
3. List rules you could not fix
   in the PR description.`;

const RELEASE_NOTES: SkillDetail = skillDetail("release-notes", {
  name: "Release notes",
  description: "Draft release notes from the PRs merged since the last tag, grouped by area.",
  skillMarkdown: `---\nname: Release notes\ndescription: d\n---\n\n# Release notes\n\n1. Find the last tag:\n   git describe --tags --abbrev=0\n2. List the PRs merged since then.\n3. Group them by area label:\n   checkout, payments, infra.\n4. One line per PR, past tense,\n   with its #number.\n5. Lay it out like template.md.\n`,
  references: [
    { path: "template.md", content: "x".repeat(1229) },
    { path: "style-guide.md", content: "x".repeat(860) },
  ],
  activeVersionId: "skill_release-notes_v3",
  activeVersionNumber: 3,
  versions: [
    skillVersion("skill_release-notes", 3, { createdAt: NOW - DAY }),
    skillVersion("skill_release-notes", 2, { createdAt: NOW - 6 * DAY }),
    skillVersion("skill_release-notes", 1, { createdAt: NOW - 13 * DAY }),
  ],
});

const ISSUE_TO_PR: SkillDetail = skillDetail("issue-to-pr", {
  ...official,
  name: "Issue -> PR",
  description: "Turn a Linear issue into a small, reviewed pull request.",
  officialVersion: "1.4.0",
  skillMarkdown: `---\nname: Issue -> PR\ndescription: d\n---\n\n# Issue -> PR\n\n1. Read the issue and its comments.\n2. Branch off main, named after it.\n3. Change only what the issue asks.\n4. Run the tests the change touches.\n5. Open a PR that links the issue.\n6. Ask for review in the conversation.\n`,
  references: [{ path: "pr-template.md", content: "x".repeat(640) }],
});

const TEAM_LINT: SkillDetail = skillDetail("team-lint", {
  ...untrusted,
  name: "Team lint",
  description: "Run the team lint rules",
  skillMarkdown: `---\nname: team-lint\ndescription: Run the team lint rules\n---\n\n${TEAM_LINT_BODY}\n`,
  activeVersionId: "skill_team-lint_v1",
  versions: [skillVersion("skill_team-lint", 1, { createdBy: "import", createdAt: NOW - 2 * MIN })],
});

const importMarkdown = (withName: boolean) =>
  `---\n${withName ? "name: team-lint\n" : ""}description: Run the team lint rules\n---\n\n${TEAM_LINT_BODY}`;

function SkillCard({ detail }: { readonly detail: SkillDetail }) {
  return (
    <BotPanelFrame>
      <SkillDetailSurface
        bot={{ environmentId: "gallery", botId: "iris" }}
        detail={detail}
        botName="Iris"
        now={NOW}
        saving={false}
        busy={false}
        onBack={noop}
        onSave={noop}
        onFork={noop}
        onExport={noop}
        onRequestRevoke={noop}
        onRestore={noop}
      />
    </BotPanelFrame>
  );
}

const ABOUT: readonly BotDocument[] = DOCUMENTS.map((doc) =>
  doc.kind === "soul"
    ? { ...doc, content: `Checkout and payments in acme-app\n${doc.content}` }
    : doc,
);

function AboutCard({
  documents,
  skills,
}: {
  readonly documents: readonly BotDocument[];
  readonly skills: readonly SkillSummary[];
}) {
  return (
    <BotPanelFrame>
      <BotAbout
        environmentId={IRIS.environmentId}
        bot={IRIS}
        documents={documents}
        canReadLive
        updatingBot={false}
        skills={skillsSummary(skills)}
        routines={documents.length > 0 ? "Weekdays at 9:00" : "None"}
        onRename={noop}
        onChangeAvatar={noop}
        onOpen={noop}
      />
    </BotPanelFrame>
  );
}

function ImportCard({ withName }: { readonly withName: boolean }) {
  return (
    <BotPanelFrame>
      <SkillImportForm
        draft={{
          markdown: importMarkdown(withName),
          name: null,
          source: "github.com/zio-labs/skills",
        }}
        existingSlugs={[]}
        pending={false}
        onMarkdownChange={noop}
        onNameChange={noop}
        onSourceChange={noop}
        onSubmit={noop}
        onBack={noop}
      />
    </BotPanelFrame>
  );
}

const CONVERSATION = createBotConversationStore("iris");

function BotMaterialsGallery() {
  const [soul, memory] = DOCUMENTS as [BotDocument, BotDocument];
  const [queryClient] = useState(() => createSigoQueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <div className="flex flex-col gap-6">
        <GalleryState title="Tasks, and a Bot without any" code="view=tasks|tasksEmpty">
          {[TASKS, []].map((tasks) => (
            <BotPanelFrame key={tasks.length}>
              <LocalTasksView
                botName="Iris"
                home={localTaskHome(tasks, { agent: IRIS.agentDriver, now: NOW })}
                unread={undefined}
                reading={false}
                onOpen={noop}
                onWrite={noop}
              />
            </BotPanelFrame>
          ))}
        </GalleryState>

        <GalleryState title="One Task: with a result, at work, not begun" code="view=task">
          {[COUPONS, FASTER, NOT_STARTED].map((task) => (
            <BotPanelFrame key={task.id}>
              <LocalTaskView
                target={TARGET}
                bot={IRIS}
                task={task}
                conversation={CONVERSATION}
                answers={answersOf(task)}
                onCorrect={() => undefined}
                computerName="Cloud computer"
                offline={false}
                livePreview={{ busyAttemptId: undefined, open: noop }}
                onBack={noop}
                onTell={noop}
                onShowInChat={noop}
                hasTerminal={() => true}
                onOpenTerminal={noop}
                onOpenChanges={noop}
              />
            </BotPanelFrame>
          ))}
        </GalleryState>

        <GalleryState
          title="About: at work, just made, and with a skill to read"
          code="view=about|aboutNew|aboutWaits"
        >
          <AboutCard documents={ABOUT} skills={SKILLS.filter(({ tainted }) => !tainted)} />
          <AboutCard documents={[]} skills={[]} />
          <AboutCard documents={ABOUT} skills={SKILLS} />
        </GalleryState>

        <GalleryState
          title="One Task with files: at work, and waiting for one"
          code="view=taskFiles|taskFilesAwaited|taskFilesGone"
        >
          {[WITH_FILES, WAITS_FOR_FILE].map((task) => (
            <BotPanelFrame key={task.id}>
              <LocalTaskView
                target={TARGET}
                bot={IRIS}
                task={task}
                conversation={CONVERSATION}
                answers={answersOf(task)}
                onCorrect={() => undefined}
                computerName="Cloud computer"
                offline={false}
                livePreview={{ busyAttemptId: undefined, open: noop }}
                onBack={noop}
                onTell={noop}
                onShowInChat={noop}
                hasTerminal={() => true}
                onOpenTerminal={noop}
                onOpenChanges={noop}
              />
            </BotPanelFrame>
          ))}
        </GalleryState>

        <GalleryState title="Skills, and a Bot without any" code="view=skills">
          {[SKILLS, []].map((skills) => (
            <BotPanelFrame key={skills.length}>
              <SkillList
                skills={skills}
                botName="Iris"
                now={NOW}
                onToggle={noop}
                onOpen={noop}
                onImport={noop}
                onBack={noop}
              />
            </BotPanelFrame>
          ))}
        </GalleryState>

        <OutsideGallery bot={IRIS} />

        <GalleryState title="Rules and Memory" code="view=rules|memory">
          <BotPanelFrame>
            <BotDocumentView
              bot={GALLERY_BOT}
              botName="Iris"
              doc={soul}
              saving={false}
              onSaveDocument={async () => undefined}
              onBack={noop}
            />
          </BotPanelFrame>
          <BotPanelFrame>
            <BotDocumentView
              bot={GALLERY_BOT}
              botName="Iris"
              doc={memory}
              saving={false}
              onSaveDocument={async () => undefined}
              onBack={noop}
            />
          </BotPanelFrame>
        </GalleryState>

        <GalleryState
          title="Skill: custom, official, untrusted"
          code="view=skill|skillOfficial|skillUntrusted"
        >
          <SkillCard detail={RELEASE_NOTES} />
          <SkillCard detail={ISSUE_TO_PR} />
          <SkillCard detail={TEAM_LINT} />
        </GalleryState>

        <GalleryState title="Add a skill, and a file without a name" code="view=import|importError">
          <ImportCard withName />
          <ImportCard withName={false} />
        </GalleryState>
      </div>
    </QueryClientProvider>
  );
}

function BotBlocksGallery() {
  const { now, notStarted } = localTaskHome(TASKS, { agent: IRIS.agentDriver, now: NOW });
  return (
    <div className="flex w-170 flex-col gap-6">
      <GalleryState title="The Tasks that a Bot gave out" code="kind=crew">
        <LocalTaskRows tasks={[...now, ...notStarted]} onOpen={noop} />
      </GalleryState>
      <GalleryState title="More than five">
        <LocalTaskRows
          tasks={[1, 2, 3, 4, 5, 6, 7].map((id) => ({
            id: String(id),
            title: `Order page ${id}`,
            line: "Claude Code is working on it",
            sign: "working",
            agent: "claude-code",
          }))}
          onOpen={noop}
        />
      </GalleryState>
      <GalleryState title="What to ask a Bot first" code="step=firstMessage">
        <BotIdeas ideas={BOT_IDEAS} onPick={noop} />
      </GalleryState>
    </div>
  );
}

export const botMaterialsEntries = {
  "bot-materials": { covers: [], render: BotMaterialsGallery },
  "bot-blocks": {
    covers: [BotIdeas, LocalTaskRows, NobodyMark, TaskSign],
    render: BotBlocksGallery,
  },
} satisfies GalleryGroup;

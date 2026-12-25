import type { BotDeliveryProof, BotDocument, BotSummary, BotTask } from "@sigo/bots/contract";
import type { SkillDetail } from "@sigo/skills/contract";
import type { ReactNode } from "react";

import { BotDocumentView } from "../../features/bots/bot-document-view.tsx";
import { BotHomeCardBody } from "../../features/bots/bot-home-card.tsx";
import { BotHomeMaterialsTab } from "../../features/bots/bot-home-materials.tsx";
import { BotHomeTasksTab } from "../../features/bots/bot-home-tasks.tsx";
import { SkillList } from "../../features/skills/bot-skill-rows.tsx";
import { SkillDetailSurface } from "../../features/skills/skill-detail-surface.tsx";
import { skillDetail, skillSummary, skillVersion } from "../../features/skills/skill-fixtures.ts";
import { SkillImportForm } from "../../features/skills/skill-import-form.tsx";
import type { GalleryGroup } from "../entry.ts";
import { GALLERY_NOW } from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";

// DeskBotMaterials (decisions 0142, 0203): what the tabs of Bot home show, and the pages over Materials, at the size of
// the card. The title row with the tabs is part of the Bot page, which the browser tests cover.

const noop = () => undefined;
const NOW = GALLERY_NOW.getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const IRIS: BotSummary = {
  id: "bot_iris",
  environmentId: "env_local",
  name: "Iris",
  preset: "issue-to-pr",
  avatar: { seed: 1, tone: 1 },
  responsibility: "Checkout engineer for zio-labs",
  runtime: "cloud",
  agentDriver: "claude-code",
  status: "active",
  createdAt: NOW - 30 * DAY,
  updatedAt: NOW - 5 * MIN,
  lastActivityAt: NOW - 5 * MIN,
  lastMessagePreview: "PR #10812 is ready",
  lastMessageSeq: 4,
  readSeq: 4,
  unread: false,
  needsYouCount: 0,
  inProgressCount: 1,
  pausedAt: null,
  soulUpdatedAt: NOW - 2 * HOUR,
  soulUpdatedBy: "user",
  memoryUpdatedAt: NOW - 5 * MIN,
  memoryUpdatedBy: "bot",
  memoryNoteCount: 14,
  autonomyLevel: "routine_questions",
  guardrails: [],
};

function proof(
  taskNumber: number,
  title: string,
  prLabel: string,
  ago: number,
  extra: Partial<BotDeliveryProof> = {},
): BotDeliveryProof {
  return {
    id: `proof_${taskNumber}`,
    botId: IRIS.id,
    taskId: `task_${taskNumber}`,
    taskNumber,
    title,
    elapsedMs: 18 * MIN,
    elapsedLabel: "18m elapsed",
    additions: 42,
    deletions: 8,
    summary: [],
    criteria: [],
    checks: [],
    media: [],
    preview: { state: "unavailable" },
    files: [],
    totalFiles: 0,
    prLabel,
    createdAt: NOW - ago,
    updatedAt: NOW - ago,
    ...extra,
  };
}

const PROOFS = [
  proof(41, "fixes Safari pay click", "PR #10812", 18 * MIN, {
    preview: { state: "ready", title: "Live preview zio-41", environmentKind: "cloud" },
    media: [
      { id: "m1", kind: "screenshot", label: "Checkout", mimeType: "image/png" },
      { id: "m2", kind: "recording", label: "Pay flow", mimeType: "video/webm" },
    ],
  }),
  proof(40, "coupon stacking", "PR #10806", DAY),
];

function task(
  number: number,
  title: string,
  status: BotTask["status"],
  extra: Partial<BotTask> = {},
): BotTask {
  return {
    id: `task_${number}`,
    botId: IRIS.id,
    number,
    title,
    source: "conversation",
    acceptanceCriteria: [],
    status,
    attemptCount: 1,
    retryCount: 0,
    maxRetries: 2,
    read: true,
    createdAt: NOW - DAY,
    updatedAt: NOW - 9 * MIN,
    ...extra,
  };
}

const TASKS = [
  task(12, "Add an index to the orders table", "needs_you"),
  task(13, "Make the checkout page open faster", "in_progress"),
  task(11, "Let two coupons work together", "waiting", { waitingReason: "ci" }),
  task(14, "Remove the old payment code", "planned"),
  task(41, "Fix Safari pay click", "done", { completedAt: NOW - 20 * MIN }),
  task(9, "Coupons show their end date", "done", { completedAt: NOW - DAY }),
];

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

const NEW_DOCUMENTS = DOCUMENTS.map((doc) => ({ ...doc, content: "" }));
const GALLERY_BOT = { environmentId: IRIS.environmentId, botId: IRIS.id };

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

/** The card of Bot home, at the board's 332px. */
function RailCard({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex h-225 w-87 flex-none">
      <div className="bot-page">
        <div className="bot-page-card bot-page-home w-83">{children}</div>
      </div>
    </div>
  );
}

function SkillCard({ detail }: { readonly detail: SkillDetail }) {
  return (
    <RailCard>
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
    </RailCard>
  );
}

function ImportCard({ withName }: { readonly withName: boolean }) {
  return (
    <RailCard>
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
    </RailCard>
  );
}

function BotMaterialsGallery() {
  const [soul, memory] = DOCUMENTS as [BotDocument, BotDocument];
  return (
    <div className="flex flex-col gap-6">
      <GalleryState title="Tasks, and a Bot without any" code="view=tasks|tasksEmpty">
        <RailCard>
          <BotHomeCardBody>
            <BotHomeTasksTab
              botName="Iris"
              tasks={TASKS}
              decisionCards={[]}
              onSelectTask={noop}
              onWrite={noop}
            />
          </BotHomeCardBody>
        </RailCard>
        <RailCard>
          <BotHomeCardBody>
            <BotHomeTasksTab
              botName="Iris"
              tasks={[]}
              decisionCards={[]}
              onSelectTask={noop}
              onWrite={noop}
            />
          </BotHomeCardBody>
        </RailCard>
      </GalleryState>

      <GalleryState title="Materials, and those of a new Bot" code="view=list|listNew">
        <RailCard>
          <BotHomeCardBody>
            <BotHomeMaterialsTab
              environmentId={IRIS.environmentId}
              bot={IRIS}
              proofs={PROOFS}
              documents={DOCUMENTS}
              savingDocument={false}
              skillsSection={
                <SkillList
                  skills={SKILLS}
                  botName="Iris"
                  now={NOW}
                  onToggle={noop}
                  onOpen={noop}
                  onImport={noop}
                />
              }
              onOpenDocument={noop}
              onSaveDocument={async () => undefined}
            />
          </BotHomeCardBody>
        </RailCard>
        <RailCard>
          <BotHomeCardBody>
            <BotHomeMaterialsTab
              environmentId={IRIS.environmentId}
              bot={{ ...IRIS, memoryNoteCount: 0 }}
              proofs={[]}
              documents={NEW_DOCUMENTS}
              savingDocument={false}
              skillsSection={
                <SkillList
                  skills={SKILLS.filter((skill) => !skill.tainted)}
                  botName="Iris"
                  now={NOW}
                  onToggle={noop}
                  onOpen={noop}
                  onImport={noop}
                />
              }
              onOpenDocument={noop}
              onSaveDocument={async () => undefined}
            />
          </BotHomeCardBody>
        </RailCard>
      </GalleryState>

      <GalleryState title="Rules and Memory" code="view=rules|memory">
        <RailCard>
          <BotDocumentView
            bot={GALLERY_BOT}
            botName="Iris"
            doc={soul}
            saving={false}
            onSaveDocument={async () => undefined}
            onBack={noop}
          />
        </RailCard>
        <RailCard>
          <BotDocumentView
            bot={GALLERY_BOT}
            botName="Iris"
            doc={memory}
            saving={false}
            onSaveDocument={async () => undefined}
            onBack={noop}
          />
        </RailCard>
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
  );
}

export const botMaterialsEntries = {
  "bot-materials": { covers: [], render: BotMaterialsGallery },
} satisfies GalleryGroup;

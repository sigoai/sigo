// Terminology guard (ADR-0056, SIGO-629): blocks the names retired by the Workspace / Space / Document rename.
// Unit-tested in tooling/tests/terminology.test.mjs. Two entrypoints share the lists below:
// - `sigo/terminology` oxlint rule (JS/TS): UI copy, API routes, D1 names in Drizzle schema, and identifiers by path.
// - `migrationTerminologyViolations` (SQL), run by tooling/check/terminology.mjs over D1 migrations after 0021.
//
// Blocked:
// 1. UI copy (Web / Mobile / Desktop, their gallery fixtures, notification and email templates): `Projects` for the
//    local unit (now `Space`), `Pages`, and `Page` listed with Tasks / Designs (shared content, now `Document`).
//    Singular `Project` stays free for future Task grouping (ADR-0056).
// 2. `/v1/spaces` anywhere outside tests (the API is `/v1/workspaces` only).
// 3. `space` / `space_*` D1 table, column, and index names in Drizzle schema files and in the workspaces context.
// 4. `space` identifiers inside the shared-container code (the Workspace was renamed from Space).
// 5. `workspace` identifiers outside the shared-container code (the workbench region was renamed to `workbench*`).
// 6. `BotTask`, `BotRun`, `DeliveryProof`, and `ProofDiff` identifiers: a Bot works on Local Tasks in Attempts
//    (ADR-0103, ADR-0104).
//
// Explicitly allowed everywhere, including Workspace code: herdr-core protocol fields (`spaces[]`, `herdr.space`,
// `herdr.tab`) and bots `*space_id` columns. Also allowed: pnpm / cargo workspaces, macOS `NSWorkspace`, tests,
// tooling and generated files (out of scope), and gallery fixture identifiers (gallery copy is still checked).
import { relative, sep } from "node:path";

/** herdr-core protocol fields keep the `space` name (ADR-0056 "not renamed"). */
const HERDR_PROTOCOL_FIELDS = new Set(["spaces", "herdr.space", "herdr.tab"]);
/** Dotted herdr fields removed from strings before D1 names are scanned. */
const HERDR_DOTTED_FIELD = /\bherdr\.(?:space|tab)\b/g;

/** Bots keep `*space_id` columns that point at herdr spaces (e.g. `active_space_id`, `terminal_space_id`). */
const BOTS_SPACE_ID = /^[a-z0-9]+(?:_[a-z0-9]+)*_space_id$/;

const SOURCE = /\.(?:ts|tsx|mts|cts|mjs|js|jsx)$/;
const EXCLUDED = /(?:\.test\.|\.spec\.|\/test\/|\/tests\/|\/testing\/|\.generated\.|\.gen\.)/;
/** Gallery fixtures (web `src/gallery/`, mobile `src/dev/gallery/`): UI copy is checked, identifiers are not. */
const GALLERY = /\/gallery\//;

/** UI copy scope: product UI plus notification and email templates. */
const UI_COPY_SCOPE =
  /^(?:apps\/(?:web|mobile|desktop)\/src\/|contexts\/notifications\/src\/|tooling\/email-templates\/src\/)/;

/** Product source checked for identifiers (tooling uses `workspace` for pnpm / cargo workspaces). */
const IDENTIFIER_SCOPE = /^(?:apps\/[^/]+\/src\/|contexts\/[^/]+\/src\/|packages\/[^/]+\/src\/)/;

/** Shared-container code: `workspace` identifiers are expected here and `space` identifiers are not. */
const WORKSPACE_HOME = [
  /^contexts\/workspaces\//,
  /^contexts\/tasks\//,
  /^contexts\/comments\//,
  /^contexts\/documents\//,
  /^packages\/collab\//,
  /^apps\/web\/src\/features\/workspaces\//,
  /^apps\/web\/src\/features\/tasks\//,
  /^apps\/web\/src\/features\/documents\//,
  /^apps\/web\/src\/features\/explainers\/(?:explainer-share-popover|workspace-explainer-view|workspace-explainer-list|workspace-explainer-discussion|workspace-explainer-copy-menu)\.tsx$/,
  /^apps\/web\/src\/features\/explainers\/use-workspace-explainer-source-count\.ts$/,
  /^apps\/mobile\/src\/workspaces\//,
  /^apps\/server\/src\/workspaces-api(?:-.+)?\.ts$/,
  /^apps\/server\/src\/workspace-(?:branch-erasure|erasure|redaction|rewrite)\.ts$/,
  /^apps\/server\/src\/workspace-backup(?:-files|-scheduler|-worker)?\.ts$/,
  /^apps\/server\/src\/workspace-file(?:s|-archive|-archive-worker)\.ts$/,
  /^apps\/server\/src\/workspace-explainer-(?:sharing|comments|copies)\.ts$/,
  /^apps\/server\/src\/workspace-(?:admission|barrier|ledger|recovery|recovery-notice|route-schema)\.ts$/,
  /^apps\/server\/src\/workspace-grant(?:s|-state|-log|-repair|-pause|-lark)\.ts$/,
  /^apps\/server\/src\/lark-verification\.ts$/,
  /^apps\/server\/src\/workspace-operator(?:-workflow|-schema)?\.ts$/,
  /^apps\/server\/src\/workspace-rebuild(?:-.+)?\.ts$/,
  /^apps\/server\/src\/workspace-store(?:-.+)?\.ts$/,
  /^apps\/server\/src\/workspace-sync-(?:contract|steps|step-v\d+)\.ts$/,
  /^apps\/server\/src\/collab-room\.ts$/,
  /^apps\/server\/src\/collab-rooms-module\.ts$/,
];

/**
 * Code outside the Workspace home that consumes Workspaces (routing, Inbox rows, account deletion, notifications,
 * deep links, cleanup on sign-out). `workspace` identifiers are allowed here; `space` keeps its local-unit meaning.
 * Add a path only when the file genuinely talks about the shared container.
 */
const WORKSPACE_CONSUMERS = [
  // Page addresses refer to both local Spaces and shared Workspaces (ADR-0136).
  /^packages\/commands\/src\/page-address\.ts$/,
  // Lark sign-in resolves a Workspace address, then opens the Workspace after authentication.
  /^contexts\/accounts\/src\/infrastructure\/lark-(?:login|mobile)\.ts$/,
  /^apps\/web\/src\/features\/account\/(?:lark-address|lark-link-page|lark-login|sign-in-page)\.tsx?$/,
  /^apps\/web\/src\/features\/settings\/sign-in-methods\.tsx$/,
  // Explainer sharing relates Account-owned pages to one Workspace (ADR-0075).
  /^contexts\/terminals\/src\/(?:operation-approval|client\/proto-inbox-codec)\.ts$/,
  /^contexts\/explainers\/src\/(?:server|store|store-workspace-copy|search-contract|share-contract|share-store|comment-contract|mention-contract|agent-access-contract|follow-up-comment-contract|follow-up-proof|follow-up-store)\.ts$/,
  /^apps\/server\/src\/(?:explainer-native-api|explainer-sharing-api|explainer-shared-access|explainer-copy-api|explainer-departures|explainer-departure-schema|explainer-comments-api|explainer-mention-api|explainer-store|explainer-store-comments|explainers-api)\.ts$/,
  /^apps\/web\/src\/features\/explainers\/(?:explainer-discovery|explainer-links|explainer-list|explainer-share-replica|explainer-comments|explainer-discussion-content|explainer-reader|use-explainer-comments|use-explainer-discussion|use-explainer-mentions|use-explainer-sharing)\.tsx?$/,
  /^contexts\/accounts\/src\/(?:client|contract)\.ts$/,
  /^contexts\/accounts\/src\/infrastructure\/auth\.ts$/,
  /^contexts\/notifications\/src\//,
  /^packages\/commands\/src\/owner\.ts$/,
  /^apps\/server\/src\/(?:account-cleanup|api|api-dispatch|api-route-policies|api-sweep|index|schema)\.ts$/,
  /^apps\/self-host\/src\/index\.ts$/,
  /^apps\/web\/src\/routes\/(?:_shell\.index|join\.\$token|_shell\.computers\.\$environmentId)\.tsx$/,
  /^apps\/web\/src\/features\/computers\/(?:computers-home|computer-surface)\.tsx$/,
  /^apps\/web\/src\/features\/shell\/(?:browser-command-palette\.tsx|web-shell\.tsx|palette-(?:groups|links)\.ts)$/,
  /^apps\/web\/src\/features\/shell\/(?:last|restore)-location\.ts$/,
  /^apps\/web\/src\/features\/shell\/sidebar\/(?:account-row|inbox-section)\.tsx$/,
  /^apps\/web\/src\/features\/desktop-host\/(?:use-desktop-palette-answers|desktop-(?:web-tab-pool(?:-state)?|host-bridge-sync|palette-search))\.tsx?$/,
  /^packages\/desktop-bridge\/src\/(?:types|senders|golden-vectors-palette-fixtures)\.ts$/,
  /^apps\/desktop\/src\/sidebar\/(?:bots-fixture-data\.ts|(?:SidebarFooter|DeskSidebar)\.tsx)$/,
  /^apps\/desktop\/src\/DesktopShell\.tsx$/,
  /^apps\/web\/src\/features\/account\/account-(?:api\.ts|deletion\.tsx|session\.ts)$/,
  /^apps\/web\/src\/features\/security\/access-scopes\.ts$/,
  /^apps\/web\/src\/ui\/limit-notice\.tsx$/,
  // Palette item refs (ADR-0065) identify Tasks, Projects, and Documents by their Workspace.
  /^packages\/commands\/src\/item-ref\.ts$/,
  // Kind labels name every Palette item kind, Workspaces included (SIGO-736).
  /^packages\/commands\/src\/palette-results\.ts$/,
  /^apps\/desktop\/src\/palette\/(?:palette-(?:item-ref|visits)\.ts|PaletteVisitRecorder(?:\.fixture)?\.tsx)$/,
  // Palette Favorites drop a departed Workspace's entries (SIGO-741).
  /^apps\/web\/src\/features\/preferences\/palette-favorites\.ts$/,
  /^apps\/mobile\/src\/(?:home-tabs|sigo)\.tsx$/,
  /^apps\/mobile\/src\/(?:android-push|app-signals|mobile-launch|push-notifications)\.ts$/,
  /^apps\/mobile\/src\/explainers\/explainer-(?:(?:data|comments|sharing)\.ts|(?:ask|screen|search|discussion|interactions|share-sheet)\.tsx)$/,
  /^apps\/mobile\/src\/inbox\//,
  /^apps\/mobile\/src\/account\/(?:account-home|lark-address|lark-login)\.tsx?$/,
  /^apps\/mobile\/src\/settings\/sign-in-methods\.tsx$/,
  /^apps\/mobile\/src\/security\/access-scopes\.ts$/,
];

const UI_COPY_RULES = [
  {
    pattern: /\bProjects\b/,
    reason: "UI copy says `Projects`; the local unit is a `Space` (ADR-0056).",
  },
  {
    pattern: /\bPages\b/,
    reason: "UI copy says `Pages`; shared content is a `Document` (ADR-0056).",
  },
  {
    pattern:
      /\b(?:Tasks?|Designs?)\s*(?:,|\/|\band\b|\bor\b)\s*Page\b|\bPage\s*(?:,|\/|\band\b|\bor\b)\s*(?:Tasks?|Designs?)\b/,
    reason: "UI copy lists `Page` as shared content; use `Document` (ADR-0056).",
  },
];

const LEGACY_ROUTE = /\/v1\/spaces\b/;
const LEGACY_ROUTE_REASON = "`/v1/spaces` was removed; use `/v1/workspaces` (ADR-0056).";

/** Lowercase D1-style `space` names: `spaces`, `space_id`, `space_memberships`, `idx_space_*`, `*_space_*`. */
const D1_SPACE_TOKEN = /(?<![A-Za-z0-9])(?:[a-z0-9]+_)*spaces?(?:_[a-z0-9]+)*(?![A-Za-z0-9])/g;

const DRIZZLE_SCHEMA =
  /^(?:apps\/[^/]+\/src|contexts\/[^/]+\/src(?:\/infrastructure)?)\/schema\.ts$/;

/** Last D1 migration that may still use `space` names (it performs the rename); later ones must not. */
export const LAST_SPACE_HISTORY_MIGRATION = 21;

export function repoPath(cwd, filename) {
  return relative(cwd, filename).split(sep).join("/");
}

/** Split an identifier into lowercase words (`parseWorkspaceJoinDeepLink` -> parse, workspace, join, deep, link). */
export function identifierWords(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

/** This module spells out the retired names it blocks. */
const SELF = "tooling/terminology-rule.mjs";

/** Return whether `path` (repo-relative) is checked by `sigo/terminology`. */
export function inScope(path) {
  return SOURCE.test(path) && !EXCLUDED.test(path) && path !== SELF;
}

function isWorkspaceHome(path) {
  return WORKSPACE_HOME.some((pattern) => pattern.test(path));
}

function allowsWorkspaceIdentifiers(path) {
  return isWorkspaceHome(path) || WORKSPACE_CONSUMERS.some((pattern) => pattern.test(path));
}

/** Pairs of words that named what a Bot worked on before Local Tasks and Attempts. */
const EARLIER_BOT_WORK = /\b(?:bot (?:tasks?|runs?)|delivery proofs?|proof diffs?)\b/;

/** Return a violation message for an identifier, or null when allowed. */
export function identifierViolation(path, name) {
  if (!inScope(path) || GALLERY.test(path) || !IDENTIFIER_SCOPE.test(path)) return null;
  const words = identifierWords(name);
  if (EARLIER_BOT_WORK.test(words.join(" "))) {
    return `Identifier \`${name}\` names work of a Bot from before ADR-0103; use \`LocalTask\`, \`Attempt\` or \`DeliveryEvidence\`.`;
  }
  if (isWorkspaceHome(path)) {
    if (HERDR_PROTOCOL_FIELDS.has(name) || BOTS_SPACE_ID.test(name)) return null;
    if (words.some((word) => word === "space" || word === "spaces")) {
      return `Identifier \`${name}\` uses \`space\` inside Workspace code; the shared container is a \`Workspace\` (ADR-0056).`;
    }
    return null;
  }
  if (allowsWorkspaceIdentifiers(path)) return null;
  if (words.some((word) => word === "workspace" || word === "workspaces")) {
    return `Identifier \`${name}\` uses \`workspace\` outside Workspace code; the workbench region is \`workbench*\` and the local unit is \`space\` (ADR-0056). Register real Workspace consumers in tooling/terminology-rule.mjs.`;
  }
  return null;
}

function d1SpaceTokens(text) {
  return [...text.matchAll(D1_SPACE_TOKEN)]
    .map(([token]) => token)
    .filter((token) => !BOTS_SPACE_ID.test(token));
}

/** Return a violation message for a string literal / template chunk / JSX text, or null when allowed. */
export function stringViolation(path, text) {
  if (typeof text !== "string" || text.length === 0 || !inScope(path)) return null;
  if (LEGACY_ROUTE.test(text)) return LEGACY_ROUTE_REASON;
  if (UI_COPY_SCOPE.test(path)) {
    for (const { pattern, reason } of UI_COPY_RULES) {
      // ADR-0064 adds Projects to shared Workspaces; the local workbench's unit remains Space.
      if (
        pattern.source === "\\bProjects\\b" &&
        /^apps\/(?:web\/src\/features\/(?:workspaces\/|documents\/|tasks\/(?:workspace-task-bar-controls|workspace-tasks-sync-context)\.tsx$)|mobile\/src\/inbox\/person-ask\.ts$)/.test(
          path,
        )
      )
        continue;
      if (pattern.test(text)) return reason;
    }
  }
  const schema = DRIZZLE_SCHEMA.test(path);
  if (schema || path.startsWith("contexts/workspaces/")) {
    // Outside schema files a bare `spaces` string is the herdr layout field, not a table name.
    if (!schema && HERDR_PROTOCOL_FIELDS.has(text)) return null;
    const [token] = d1SpaceTokens(text.replace(HERDR_DOTTED_FIELD, ""));
    if (token) {
      return `D1 name \`${token}\` uses \`space\`; Workspace tables and columns use \`workspace\` (ADR-0056).`;
    }
  }
  return null;
}

/** Return violation messages for a D1 migration file (`NNNN_name.sql`); migrations up to 0021 are history. */
export function migrationTerminologyViolations(fileName, sql) {
  const match = /^(\d+)_.*\.sql$/.exec(fileName);
  if (!match || Number(match[1]) <= LAST_SPACE_HISTORY_MIGRATION) return [];
  const withoutComments = sql.replace(/--[^\n]*/g, "");
  return [...new Set(d1SpaceTokens(withoutComments))].map(
    (token) =>
      `${fileName}: D1 name \`${token}\` uses \`space\`; Workspace tables and columns use \`workspace\` (ADR-0056).`,
  );
}

export const terminologyRule = {
  meta: { schema: [], messages: { violation: "{{reason}}" } },
  create(context) {
    const path = repoPath(context.cwd, context.filename);
    if (!inScope(path)) return {};
    function checkName(node, name) {
      const reason = identifierViolation(path, name);
      if (reason) context.report({ node, messageId: "violation", data: { reason } });
    }
    function checkText(node, text) {
      const reason = stringViolation(path, text);
      if (reason) context.report({ node, messageId: "violation", data: { reason } });
    }
    return {
      Identifier: (node) => checkName(node, node.name),
      JSXIdentifier: (node) => checkName(node, node.name),
      PrivateIdentifier: (node) => checkName(node, node.name),
      JSXText: (node) => checkText(node, node.value),
      Literal(node) {
        if (node.regex || typeof node.value !== "string") return;
        checkText(node, node.value);
      },
      TemplateElement: (node) => checkText(node, node.value?.cooked),
    };
  },
};

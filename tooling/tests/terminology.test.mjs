import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cwd } from "node:process";

import { test } from "vitest";

import { checkMigrationTerminology } from "../check/terminology.mjs";
import plugin from "../oxlint-plugin-sigo.mjs";
import {
  identifierViolation,
  identifierWords,
  migrationTerminologyViolations,
  stringViolation,
} from "../terminology-rule.mjs";

const root = cwd();

test("identifierWords splits camelCase, PascalCase, and SCREAMING_SNAKE names", () => {
  assert.deepEqual(identifierWords("parseWorkspaceJoinDeepLink"), [
    "parse",
    "workspace",
    "join",
    "deep",
    "link",
  ]);
  assert.deepEqual(identifierWords("WORKSPACE_SETTINGS_PAGES"), ["workspace", "settings", "pages"]);
  assert.deepEqual(identifierWords("NSWorkspaceWillPowerOff"), [
    "ns",
    "workspace",
    "will",
    "power",
    "off",
  ]);
  assert.deepEqual(identifierWords("spacer"), ["spacer"]);
});

test("UI copy blocks Projects and Pages for the local unit and shared content (ADR-0056)", () => {
  const ui = "apps/web/src/features/workbench/workbench-sidebar.tsx";
  for (const text of [
    "Projects",
    "Show in Projects",
    "A Workspace holds the Tasks, Pages and Designs you share",
    "You'll see every Task, Page, Design, and published evidence",
    "a link to a Task / Page / Design",
  ]) {
    assert.ok(stringViolation(ui, text), `should block: ${text}`);
  }
  assert.ok(stringViolation("apps/mobile/src/home-tabs.tsx", "Projects"));
  assert.ok(stringViolation("tooling/email-templates/src/workspace-invitation-email.tsx", "Pages"));

  for (const text of [
    "Spaces",
    "Space repository",
    // Singular `Project` is reserved for future Task grouping (ADR-0056).
    "New Project",
    "Project repository",
    "Page not found",
    "Page up",
    "You'll see every Task, Document, Design, and published evidence",
  ]) {
    assert.equal(stringViolation(ui, text), null, text);
  }
  // Gallery fixtures render product UI, so their copy is checked; their identifiers are not.
  assert.ok(stringViolation("apps/web/src/gallery/entries/x.tsx", "Projects"));
  assert.ok(stringViolation("apps/mobile/src/dev/gallery/entries/x.tsx", "Pages"));
  // Tests are out of scope.
  assert.equal(stringViolation("apps/web/src/features/workbench/x.test.tsx", "Projects"), null);
  // Documents mention picker groups Workspace Projects alongside People, Tasks, and Documents.
  assert.equal(
    stringViolation("apps/web/src/features/documents/document-mention-menu.tsx", "Projects"),
    null,
  );
  // An invitation says what a Workspace holds, on the phone too.
  assert.equal(stringViolation("apps/mobile/src/inbox/person-ask.ts", "Projects"), null);
});

test("/v1/spaces is blocked outside tests", () => {
  assert.ok(stringViolation("apps/desktop/src/account-proxy.ts", "/v1/spaces"));
  assert.ok(stringViolation("tooling/dev/src/inspect-cli.ts", "/v1/spaces/inbox"));
  assert.equal(stringViolation("apps/desktop/src/account-proxy.ts", "/v1/workspaces"), null);
  assert.equal(stringViolation("apps/server/test/workspaces.test.ts", "/v1/spaces"), null);
});

test("D1 space names are blocked in Drizzle schema and the workspaces context; bots *space_id is allowed", () => {
  const schema = "contexts/workspaces/src/infrastructure/schema.ts";
  for (const text of ["space_memberships", "space_id", "spaces", "workspace_idx_space_key"]) {
    assert.ok(stringViolation(schema, text), `should block: ${text}`);
  }
  assert.ok(stringViolation("apps/server/src/schema.ts", "space_invitations"));
  assert.ok(
    stringViolation(
      "contexts/workspaces/src/infrastructure/inbox-store.ts",
      "select 1 from space_memberships m2 where",
    ),
  );
  for (const text of [
    "workspace_memberships",
    "workspace_id",
    "workspace_member_events_workspace_idx",
  ]) {
    assert.equal(stringViolation(schema, text), null, text);
  }
  // herdr-core protocol fields pass inside Workspace code; D1 `spaces` stays blocked in schema files.
  for (const text of ["herdr.space", "herdr.tab", "spaces", "read herdr.space and herdr.tab"]) {
    assert.equal(stringViolation("contexts/workspaces/src/x.ts", text), null, text);
  }
  assert.ok(stringViolation("contexts/workspaces/src/x.ts", "herdr.space joins space_memberships"));
  // bots keeps herdr space ids in its own store.
  assert.equal(stringViolation("contexts/bots/src/contract/tasks.ts", "active_space_id"), null);
  assert.equal(stringViolation(schema, "active_space_id"), null);
});

test("space identifiers are blocked inside Workspace code; herdr fields elsewhere are allowed", () => {
  for (const [path, name] of [
    ["contexts/workspaces/src/domain/membership.ts", "SpaceMembership"],
    ["contexts/workspaces/src/infrastructure/schema.ts", "spaceMemberships"],
    ["contexts/documents/src/document-contract.ts", "SpaceDocument"],
    ["apps/web/src/features/workspaces/workspace-switcher.tsx", "currentSpace"],
    ["apps/mobile/src/workspaces/workspace-join-sheet.tsx", "SPACE_LIMIT"],
    ["apps/server/src/workspaces-api.ts", "spacesRouter"],
  ]) {
    assert.ok(identifierViolation(path, name), `should block ${name} in ${path}`);
  }
  assert.equal(
    identifierViolation("contexts/documents/src/document-contract.ts", "WorkspaceDocument"),
    null,
  );
  // Words that merely contain "space".
  assert.equal(identifierViolation("contexts/workspaces/src/domain/x.ts", "namespace"), null);
  assert.equal(identifierViolation("contexts/workspaces/src/domain/x.ts", "spacer"), null);
  // herdr-core protocol fields and bots *space_id keep `space` even inside Workspace code.
  for (const name of ["spaces", "active_space_id", "terminal_space_id"]) {
    assert.equal(identifierViolation("contexts/workspaces/src/x.ts", name), null, name);
  }
  // herdr-core protocol fields keep `space` outside Workspace code.
  for (const name of ["spaces", "space", "spaceId", "activeSpaceId"]) {
    assert.equal(
      identifierViolation("contexts/terminals/src/infrastructure/core-inbox.ts", name),
      null,
    );
    assert.equal(identifierViolation("contexts/bots/src/contract/schemas.ts", name), null);
  }
});

test("workspace identifiers are blocked outside Workspace code and its registered consumers", () => {
  for (const [path, name] of [
    ["apps/web/src/features/workbench/workbench-layout.tsx", "shownWorkspaceId"],
    ["apps/web/src/features/workbench/terminal-spaces.ts", "WorkspaceRegion"],
    ["packages/keymap/src/actions.ts", "focusWorkspace"],
    ["contexts/terminals/src/domain/layout.ts", "WORKSPACE_PANE"],
    ["apps/desktop/src/window.ts", "workspaceBounds"],
  ]) {
    assert.ok(identifierViolation(path, name), `should block ${name} in ${path}`);
  }
  for (const [path, name] of [
    ["contexts/workspaces/src/contract.ts", "WorkspaceMembership"],
    ["apps/web/src/features/workspaces/workspaces-view.tsx", "WorkspacesView"],
    ["apps/mobile/src/inbox/account-inbox-feed.ts", "useAccountWorkspaceInbox"],
    ["apps/web/src/routes/_shell.index.tsx", "WorkspacesView"],
    ["apps/mobile/src/home-tabs.tsx", "workspaceInbox"],
    ["contexts/notifications/src/contract.ts", "WorkspaceInvitationEmail"],
    // Tests, fixtures, and tooling (pnpm / cargo / Multica workspaces) are out of identifier scope.
    ["apps/web/src/features/workbench/workbench-layout.test.tsx", "workspaceFixture"],
    ["apps/web/src/gallery/entries/workspace-share.tsx", "workspaceFixture"],
    ["tooling/check/workspace-graph.mjs", "loadWorkspaceGraph"],
    ["tooling/ticket/tracker.mjs", "multicaWorkspace"],
  ]) {
    assert.equal(identifierViolation(path, name), null, `${name} in ${path}`);
  }
});

test("the names of Bot work from before Local Tasks and Attempts are blocked (ADR-0103)", () => {
  const web = "apps/web/src/features/bots/bot-page.tsx";
  for (const name of ["BotTask", "listBotTasks", "botRunId", "submitDeliveryProof", "getProofDiff"])
    assert.ok(identifierViolation(web, name), `should block: ${name}`);
  for (const name of ["BotRuntimeTarget", "LocalTask", "botRunning", "dpopProof", "proofKey"])
    assert.equal(identifierViolation(web, name), null);
});

test("D1 migrations after 0021 must not reintroduce space names", () => {
  assert.deepEqual(
    migrationTerminologyViolations(
      "0022_tags.sql",
      "CREATE TABLE `space_tags` (`id` text, `space_id` text);\nCREATE INDEX `idx_spaces` ON `space_tags` (`space_id`);",
    ),
    [
      "0022_tags.sql: D1 name `space_tags` uses `space`; Workspace tables and columns use `workspace` (ADR-0056).",
      "0022_tags.sql: D1 name `space_id` uses `space`; Workspace tables and columns use `workspace` (ADR-0056).",
      "0022_tags.sql: D1 name `idx_spaces` uses `space`; Workspace tables and columns use `workspace` (ADR-0056).",
    ],
  );
  // History up to the rename migration itself is never rewritten.
  assert.deepEqual(
    migrationTerminologyViolations("0021_workspaces.sql", "DROP TABLE `space_memberships`;"),
    [],
  );
  assert.deepEqual(
    migrationTerminologyViolations(
      "0019_space_invite_links.sql",
      "CREATE TABLE `space_invite_links`",
    ),
    [],
  );
  // Workspace names, comments, and bots-style *_space_id columns pass.
  assert.deepEqual(
    migrationTerminologyViolations(
      "0022_tags.sql",
      "-- replaces the old spaces table\nCREATE TABLE `workspace_tags` (`workspace_id` text, `terminal_space_id` text);",
    ),
    [],
  );
});

test("checkMigrationTerminology scans migration directories and passes on the current tree", () => {
  assert.deepEqual(checkMigrationTerminology(root), []);

  const dir = mkdtempSync(join(tmpdir(), "sigo-terminology-"));
  try {
    mkdirSync(join(dir, "migrations"));
    writeFileSync(
      join(dir, "migrations", "0021_workspaces.sql"),
      "ALTER TABLE `spaces` RENAME TO `workspaces`;",
    );
    writeFileSync(
      join(dir, "migrations", "0022_bad.sql"),
      "CREATE TABLE `space_labels` (`id` text);",
    );
    writeFileSync(
      join(dir, "migrations", "0023_good.sql"),
      "CREATE TABLE `workspace_labels` (`id` text);",
    );
    assert.deepEqual(checkMigrationTerminology(dir, ["migrations"]), [
      "migrations/0022_bad.sql: D1 name `space_labels` uses `space`; Workspace tables and columns use `workspace` (ADR-0056).",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sigo/terminology reports identifiers, UI copy, and routes through the oxlint visitor", () => {
  const rule = plugin.rules.terminology;
  const run = (filename, visit) => {
    const reported = [];
    const listeners = rule.create({
      cwd: root,
      filename: resolve(root, filename),
      report: (issue) => reported.push(issue),
    });
    visit(listeners);
    return reported.length;
  };

  // Red: workbench file with a workspace identifier, Projects copy, and a legacy route.
  assert.equal(
    run("apps/web/src/features/workbench/workbench-layout.tsx", (on) => {
      on.Identifier({ name: "shownWorkspaceId" });
      on.JSXText({ value: "Projects" });
      on.Literal({ value: "/v1/spaces" });
      on.TemplateElement({ value: { cooked: "Tasks, Pages and Designs" } });
    }),
    4,
  );
  // Green: allowlisted herdr fields, Space copy, and the new route.
  assert.equal(
    run("apps/web/src/features/workbench/workbench-layout.tsx", (on) => {
      on.Identifier({ name: "spaces" });
      on.Identifier({ name: "spaceId" });
      on.JSXText({ value: "Spaces" });
      on.Literal({ value: "/v1/workspaces" });
      on.Literal({ value: /Projects/, regex: { pattern: "Projects" } });
    }),
    0,
  );
  // Out of scope: tests register no listeners.
  assert.deepEqual(
    Object.keys(
      rule.create({
        cwd: root,
        filename: resolve(root, "apps/server/test/workspaces.test.ts"),
        report: () => {},
      }),
    ),
    [],
  );
});

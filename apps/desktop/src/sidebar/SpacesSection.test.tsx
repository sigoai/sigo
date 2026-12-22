import { expect, open, test } from "nsh/test";

test("SpacesSection renders multi-computer groups, canonical names, worktree nesting, remote machines, and native menus", async () => {
  const app = await open("./SpacesSection.fixture.tsx", { platform: "macos" });

  // Computer groups and status indicators.
  expect(app.shows("MacBook Pro")).toBe(true);
  expect(app.shows("vps-tokyo")).toBe(true);
  expect(app.shows("Offline 12 min")).toBe(true);
  expect(app.shows("build-box")).toBe(true);
  expect(app.shows("Unable to access")).toBe(true);
  expect(app.shows("studio-mac")).toBe(true);
  expect(app.shows("Approve 123-456")).toBe(true);
  expect(app.shows("cloud-dev")).toBe(true);
  expect(app.shows("Sleeping")).toBe(true);

  // Canonical Space names, letter tiles, non-default branch + behind count, and hidden default main.
  expect(app.shows("sigo")).toBe(true);
  expect(app.shows("id:space-branch-space-sigo")).toBe(false);
  expect(app.shows("acme-app")).toBe(true);
  expect(app.shows("develop")).toBe(true);
  expect(app.shows("↓3")).toBe(true);
  expect(app.shows("~/notes")).toBe(true);

  // Linked worktree nesting with elbow guide lines and aggregated status dots.
  expect(app.shows("feat/sigo-1105")).toBe(true);
  expect(app.shows("desktop-fix")).toBe(true);
  expect(app.shows("id:space-worktree-elbow-space-wt-1")).toBe(true);
  expect(app.shows("id:space-worktree-guide-space-wt-1")).toBe(true);
  expect(app.shows("id:space-worktree-status-space-wt-1")).toBe(true);

  // Remote machines grouped under host Computer.
  expect(app.shows("gpu-box")).toBe(true);
  expect(app.shows("No Spaces yet")).toBe(true);
  expect(app.shows("staging-vm")).toBe(true);
  expect(app.shows("SSH connection refused")).toBe(true);

  // Computer filter native menu switches to This computer without whole-tree rebuild.
  const baselineMounts = app.workCounts().mountItems;
  await app.press("id:spaces-computer-filter");
  await app.press("id:btn-read-menu");
  expect(
    app.shows(
      "text:menu:spaces-computer-filter:[filter-this,filter-all*,---,filter-env-env-local,filter-env-env-tokyo,filter-env-env-refused,filter-env-env-pending,filter-env-env-cloud]",
    ),
  ).toBe(true);

  const beforeFilter = app.workCounts();
  await app.press("id:btn-pick-filter-this");
  await app.waitFor("Action: filter:this");
  expect(app.shows("This computer")).toBe(true);
  expect(app.shows("vps-tokyo")).toBe(false);
  const afterFilter = app.workCounts();
  expect(afterFilter.mountItems - beforeFilter.mountItems).toBeLessThan(baselineMounts / 2);

  // Switch back to All computers.
  await app.press("id:spaces-computer-filter");
  await app.press("id:btn-pick-filter-all");
  await app.waitFor("Action: filter:all");
  expect(app.shows("vps-tokyo")).toBe(true);

  // Retry on refused computer dispatches retry.
  await app.press("id:computer-retry-env-refused");
  await app.waitFor("Action: retry:env-refused");

  // Right-click local Space opens its native menu.
  await app.rightClick("id:workbench-space-space-sigo");
  await app.press("id:btn-read-menu");
  expect(
    app.shows(
      "text:menu:space-context-space-sigo:[space-rename,space-open-in-finder,space-copy-path,---,space-new-worktree,space-open-worktree,---,space-footer]",
    ),
  ).toBe(true);

  // Trigger Open in Finder via menu probe.
  await app.press("id:btn-pick-finder");
  await app.waitFor("Action: finder:/Users/dev/sigo");

  // Trigger IME-safe inline rename via menu probe.
  await app.rightClick("id:workbench-space-space-sigo");
  await app.press("id:btn-pick-rename");
  await app.waitFor("id:space-rename-input-space-sigo");

  // While IME is composing, pressing Enter must NOT commit or close the rename input.
  await app.compose("id:space-rename-input-space-sigo", "zhong");
  await app.keyboard.press("Enter");
  expect(app.shows("id:space-rename-input-space-sigo")).toBe(true);

  // End composition, type final name, and submit to commit.
  await app.compose("id:space-rename-input-space-sigo", "");
  await app.clear("id:space-rename-input-space-sigo");
  await app.type("id:space-rename-input-space-sigo", "sigo-main");
  await app.submit("id:space-rename-input-space-sigo");
  await app.waitFor("Action: rename:space-sigo:sigo-main");

  // The worktree action targets the right-clicked Space, not the active one.
  await app.rightClick("id:workbench-space-space-acme");
  await app.press("id:btn-pick-new-worktree");
  await app.waitFor("Action: worktree:new:space-acme");

  // The header button creates a worktree from the active Space.
  await app.press("id:computer-new-worktree-env-local");
  await app.waitFor("Action: worktree:new:space-sigo");

  // The Computer row menu.
  await app.rightClick("id:spaces-computer-header-env-local");
  await app.press("id:btn-read-menu");
  expect(
    app.shows(
      "text:menu:computer-context-env-local:[computer-new-space,---,computer-show-in-my-computers,computer-settings]",
    ),
  ).toBe(true);
  await app.press("id:btn-pick-computer-settings");
  await app.waitFor("Action: computer-settings");
  await app.rightClick("id:spaces-computer-header-env-local");
  await app.press("id:btn-pick-new-space");
  await app.waitFor("Action: create:env-local");

  // Another Computer has no settings row, and an offline one says since when.
  await app.rightClick("id:spaces-computer-header-env-tokyo");
  await app.press("id:btn-read-menu");
  expect(
    app.shows(
      "text:menu:computer-context-env-tokyo:[computer-new-space,---,computer-show-in-my-computers,---,computer-footer]",
    ),
  ).toBe(true);
  await app.press("id:btn-pick-new-space");
  expect(app.shows("Action: create:env-local")).toBe(true);
  await app.press("id:btn-pick-my-computers");
  await app.waitFor("Action: my-computers");

  // A Space on another Computer has no Open in Finder and no footer.
  await app.rightClick("id:workbench-space-space-api");
  await app.press("id:btn-read-menu");
  expect(
    app.shows(
      "text:menu:space-context-space-api:[space-rename,space-copy-path,---,space-new-worktree,space-open-worktree]",
    ),
  ).toBe(true);
});

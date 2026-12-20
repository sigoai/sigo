import { join } from "node:path";

import type { Board } from "./boards.ts";
import { parseFixture, type FixtureTarget } from "./fixtures.ts";
import type { Platform, Status } from "./manifest.ts";
import type { BoardEntry } from "./manifest.ts";
import { expectedShots, shotsDir } from "./shots.ts";

/**
 * Each state group × theme of a record expands into one comparison row.
 * `auto` rows are captured automatically from the Gallery page and produce side-by-side images; `manual` rows give the command or skill to capture with.
 */
export type FixturePlanRow = {
  entryIndex: number;
  board: string;
  platform: Platform;
  status: Status;
  state: Record<string, string>;
  theme: string;
  /** Repo-relative path of the board PNG; the script draws a placeholder when it has not been captured yet. */
  boardShot: string;
  fixture: FixtureTarget;
  kind: "auto" | "manual";
  /** Gallery page URL; only `auto` rows have one. */
  url: string | undefined;
  selector: string | undefined;
  /** How to capture manually, or the reason when an auto row lacks a condition. */
  note: string;
  command: string | undefined;
};

/**
 * The block for the matching state on the Web Gallery page. The manifest only records the page id; which block is picked is maintained here;
 * it selects the demo area of the state block (`> div`), without the page title. When adding a `gallery:` fixture whose page structure or state code does not match, add an entry here.
 */
const GALLERY_SELECTORS: Record<string, (state: Record<string, string>) => string | undefined> = {
  "chat-thread": (state) =>
    state.requestMode === undefined
      ? undefined
      : `[data-gallery-state="requestMode=${state.requestMode}"] > div`,
  "request-card": (state) =>
    state.requestMode === undefined
      ? undefined
      : `[data-gallery-state="requestMode=${state.requestMode}"] > div`,
  "computer-service": (state) =>
    state.state === undefined
      ? undefined
      : `[data-gallery-state="state=${state.state}"] > div > div`,
  "pane-card": (state) =>
    state.status === undefined ? undefined : `[data-gallery-state="status=${state.status}"] > div`,
  "pane-card-chat": (state) =>
    state.view !== "chat"
      ? undefined
      : `[data-gallery-state="view=chat requestMode=${state.requestMode ?? "keys"}"] > div`,
};

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const stateText = (state: Record<string, string>) =>
  Object.entries(state)
    .map(([axis, value]) => `${axis}=${value}`)
    .join(", ") || "default";

function manualNote(target: FixtureTarget): { note: string; command: string | undefined } {
  switch (target.kind) {
    case "mobile-gallery":
      return {
        note: `Open component ${target.component} in the mobile Gallery (sigo://dev/gallery), capturing one image each for light and dark themes`,
        command:
          "Follow the verify-mobile skill to start the simulator and open sigo://dev/gallery",
      };
    case "desktop-native":
      if (target.mode === "fixture") {
        return {
          note: `Capture component state matrix ${target.path} with nsh test --target macos`,
          command: `pnpm --filter @sigo/desktop capture:fixtures -- ${shellQuote(target.path)}`,
        };
      }
      return {
        note: `Capture native desktop window screenshot via sigo.automation.v1 in "${target.title}"`,
        command: `pnpm exec playwright test --config tooling/tests/playwright.config.ts ${shellQuote(target.spec)} -g ${shellQuote(target.title)}`,
      };
    case "e2e":
      return {
        note: `Take a screenshot after Playwright case "${target.title}" passes`,
        command: `pnpm exec playwright test --config tooling/tests/playwright.config.ts ${shellQuote(target.spec)} -g ${shellQuote(target.title)}`,
      };
    case "manual":
      return {
        note: `Capture a live screenshot following .agents/skills/${target.skill}/SKILL.md`,
        command: `Open .agents/skills/${target.skill}/SKILL.md`,
      };
    case "gallery":
      return {
        note: `Gallery page ${target.id} needs the Gallery server started first (--gallery-origin)`,
        command: `pnpm exec vite build --config apps/web/vite.gallery.config.ts`,
      };
  }
}

/** Expands the affected records from the manifest into a comparison checklist; only records that are implemented / partial and have a fixture are included. */
export function planFixtures(
  boards: Board[],
  entries: BoardEntry[],
  options: { boardNames?: readonly string[]; galleryOrigin?: string } = {},
): FixturePlanRow[] {
  const byName = new Map(boards.map((board) => [board.name, board]));
  const wanted = options.boardNames;
  const rows: FixturePlanRow[] = [];
  entries.forEach((entry, entryIndex) => {
    if (entry.status === "not-started" || entry.fixture === undefined) return;
    if (wanted !== undefined && wanted.length > 0 && !wanted.includes(entry.board)) return;
    const board = byName.get(entry.board);
    if (board === undefined) return;
    const parsed = parseFixture(entry.fixture);
    if (!parsed.ok) return;
    const target = parsed.target;
    for (const shot of expectedShots(board, [entry])) {
      const boardShot = `${shotsDir(board.name)}/${shot.file}`;
      if (target.kind === "gallery") {
        const selector = GALLERY_SELECTORS[target.id]?.(shot.state);
        const origin = options.galleryOrigin?.replace(/\/$/, "");
        if (origin === undefined) {
          const manual = manualNote(target);
          rows.push({
            entryIndex,
            board: board.name,
            platform: entry.platform,
            status: entry.status,
            state: shot.state,
            theme: shot.theme,
            boardShot,
            fixture: target,
            kind: "manual",
            url: undefined,
            selector,
            note: manual.note,
            command: manual.command,
          });
          continue;
        }
        if (selector === undefined) {
          rows.push({
            entryIndex,
            board: board.name,
            platform: entry.platform,
            status: entry.status,
            state: shot.state,
            theme: shot.theme,
            boardShot,
            fixture: target,
            kind: "manual",
            url: undefined,
            selector: undefined,
            note: `Gallery page ${target.id} has no registered state selector, so this block cannot be captured automatically`,
            command: undefined,
          });
          continue;
        }
        const galleryTheme = shot.theme === "fixed" ? "dark" : shot.theme;
        rows.push({
          entryIndex,
          board: board.name,
          platform: entry.platform,
          status: entry.status,
          state: shot.state,
          theme: shot.theme,
          boardShot,
          fixture: target,
          kind: "auto",
          url: `${origin}/gallery.html?entry=${target.id}&theme=${galleryTheme}`,
          selector,
          note: `${stateText(shot.state)} (${shot.theme})`,
          command: undefined,
        });
        continue;
      }
      const manual = manualNote(target);
      rows.push({
        entryIndex,
        board: board.name,
        platform: entry.platform,
        status: entry.status,
        state: shot.state,
        theme: shot.theme,
        boardShot,
        fixture: target,
        kind: "manual",
        url: undefined,
        selector: undefined,
        note: manual.note,
        command: manual.command,
      });
    }
  });
  return rows;
}

/** The fixture is already validated by design:check; here only the prefix is read, and rows that fail to parse are skipped by the caller. */
export const compareOutput = (outDir: string, row: FixturePlanRow) =>
  join(
    outDir,
    `${row.board}__${row.boardShot
      .split("/")
      .at(-1)!
      .replace(/\.png$/, "")}.compare.png`,
  );

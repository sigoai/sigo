import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import type {
  ConformanceRequest,
  ImplementationCapture,
  ImplementationSource,
} from "./conformance.ts";
import { FIXED_THEME } from "./shots.ts";

/**
 * The design shot store: implementation screenshots recorded by Playwright specs and workbench capture runs, keyed by board
 * state, for `design:conformance` to compare with board renders. Each recording is `<dir>/<Board>/<name>.png` with a
 * `<name>.json` record naming the board, state and theme it shows. Recorders write only when `SIGO_DESIGN_SHOTS` names the
 * store, so ordinary test runs are unaffected.
 */

/** Default store, relative to the repo root. */
export const DEFAULT_DESIGN_SHOTS = ".scratch/design-shots";
/** Environment variable that turns recording on and names the store directory. */
export const DESIGN_SHOTS_ENV = "SIGO_DESIGN_SHOTS";

const recordSchema = z.strictObject({
  board: z.string().min(1),
  state: z.record(z.string(), z.string()),
  theme: z.string().min(1),
});

/** What one recorded screenshot shows. `theme` is omitted for boards without themes. */
export type DesignShotRecord = { board: string; state: Record<string, string>; theme?: string };

const sanitize = (value: string) => value.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** File stem of a recording: its axes in name order, then the theme, so one state has one file. */
function stemOf(record: Required<DesignShotRecord>): string {
  const axes = Object.entries(record.state)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([axis, value]) => `${sanitize(axis)}-${sanitize(value)}`);
  return `${axes.length === 0 ? "default" : axes.join("__")}.${sanitize(record.theme)}`;
}

/** Writes one recording into the store, replacing an earlier recording of the same state. */
export function writeDesignShot(dir: string, shot: DesignShotRecord, png: Buffer): void {
  const record = { board: shot.board, state: shot.state, theme: shot.theme ?? FIXED_THEME };
  const boardDir = join(dir, sanitize(record.board));
  mkdirSync(boardDir, { recursive: true });
  const stem = stemOf(record);
  writeFileSync(join(boardDir, `${stem}.png`), png);
  writeFileSync(join(boardDir, `${stem}.json`), `${JSON.stringify(record, null, 2)}\n`);
}

type Stored = z.infer<typeof recordSchema> & { png: string };

/** One record file; undefined when it is not a well-formed record (bad JSON or wrong shape). Read errors propagate. */
function readRecord(file: string): z.infer<typeof recordSchema> | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    // A half-written or hand-edited record is skipped; failing to read the file at all is a real problem.
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  const parsed = recordSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** Every well-formed recording that has its screenshot; malformed records are skipped. */
function readStore(dir: string): Stored[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const boardDir = join(dir, entry.name);
      return readdirSync(boardDir)
        .filter((file) => file.endsWith(".json"))
        .flatMap((file) => {
          const png = join(boardDir, file.replace(/\.json$/, ".png"));
          const record = readRecord(join(boardDir, file));
          return record !== undefined && existsSync(png) ? [{ ...record, png }] : [];
        });
    });
}

/** A recording shows the requested state when board and theme agree and every axis the state names has the same value. */
function recordingFor(store: Stored[], request: ConformanceRequest): Stored | undefined {
  return store.find(
    (record) =>
      record.board === request.board.name &&
      record.theme === request.shot.theme &&
      Object.entries(request.shot.state).every(([axis, value]) => record.state[axis] === value),
  );
}

export function storeSource(
  dir: string,
  source: Pick<ImplementationSource, "kind" | "accepts">,
  missingReason: (request: ConformanceRequest) => string,
): ImplementationSource {
  return {
    ...source,
    crop: true,
    capture: async (requests) => {
      const store = readStore(dir);
      return requests.map((request): ImplementationCapture => {
        const record = recordingFor(store, request);
        return record === undefined
          ? { status: "missing", reason: missingReason(request) }
          : { status: "captured", png: readFileSync(record.png) };
      });
    },
  };
}

/** Screenshots for `e2e:<spec>#<title>` fixtures, recorded by that Playwright case. `label` names the store in reasons. */
export function e2eSource(dir: string, label = dir): ImplementationSource {
  return storeSource(dir, { kind: "e2e" }, ({ fixture }) => {
    const where = fixture.kind === "e2e" ? ` in "${fixture.title}" (${fixture.spec})` : "";
    return `No e2e screenshot recorded for this state: call recordDesignShot()${where} and run it with ${DESIGN_SHOTS_ENV}=${label}`;
  });
}

/** Verification skills whose states come from the live Web or Desktop workbench. */
export const WORKBENCH_SKILLS = ["verify-web", "verify-desktop"] as const;

/** Screenshots for `manual:verify-web` / `manual:verify-desktop` fixtures, recorded from the live workbench. */
export function workbenchSource(dir: string, label = dir): ImplementationSource {
  return storeSource(
    dir,
    {
      kind: "manual",
      accepts: (fixture) =>
        fixture.kind === "manual" &&
        (WORKBENCH_SKILLS as readonly string[]).includes(fixture.skill),
    },
    ({ fixture }) =>
      `No workbench screenshot recorded for this state: record it with recordDesignShot() from pnpm design:capture or a ${fixture.kind === "manual" ? fixture.skill : "verify-web"} run (${DESIGN_SHOTS_ENV}=${label})`,
  );
}

import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

import { withoutStateReset } from "./arguments.ts";
import { databasesOf, describeContents } from "./state-namespaces.ts";

// Migration drift (SIGO-1162): the Host daemon refuses to use a store that was written with other migrations and reports
// it as a degraded module. `sigo doctor` is the public way to read that report; its own next step moves the
// store of the installed service aside, so the dev entrypoint prints a command for this instance instead.

const runFile = promisify(execFile);

export interface MigrationDrift {
  readonly namespace: string;
  readonly version: number;
  readonly expected: string;
  readonly actual: string;
}

const doctorReportSchema = z.object({
  type: z.literal("doctor"),
  checks: z.array(z.object({ code: z.string(), message: z.string() })),
});

const failedCommandSchema = z.object({ stdout: z.string() });

/** `MigrationDrift::summary` in `crates/sigo-store/src/ledger.rs`; the report has no structured details. */
const DRIFT_SUMMARY =
  /Migration drift in namespace '([^']+)' at version (\d+): expected (.+?), found (.+?)\.(?:\s|$)/;

/** Every Migration drift in the output of `sigo doctor --json`. */
export function parseMigrationDrift(output: string): MigrationDrift[] {
  let json: unknown;
  try {
    json = JSON.parse(output);
  } catch {
    // The report is a diagnostic: an older or broken binary only means that nothing is printed.
    return [];
  }
  const report = doctorReportSchema.safeParse(json);
  if (!report.success) return [];
  return report.data.checks
    .filter((check) => check.code === "store_degraded")
    .flatMap((check) => {
      const [, namespace, version, expected, actual] = DRIFT_SUMMARY.exec(check.message) ?? [];
      return namespace && version && expected && actual
        ? [{ namespace, version: Number(version), expected, actual }]
        : [];
    });
}

/** Ask the running Host daemon that `env` points to. Never fails, because the daemon works without it. */
export async function readMigrationDrift(
  binary: string,
  env: NodeJS.ProcessEnv,
): Promise<MigrationDrift[]> {
  try {
    const { stdout } = await runFile(binary, ["doctor", "--offline", "--json"], {
      env,
      timeout: 10_000,
    });
    return parseMigrationDrift(stdout);
  } catch (error: unknown) {
    // doctor exits with 1 when any check fails, which a degraded module always does.
    const failed = failedCommandSchema.safeParse(error);
    return failed.success ? parseMigrationDrift(failed.data.stdout) : [];
  }
}

function shellQuote(argument: string): string {
  return /^[\w@%+=:,./-]+$/.test(argument) ? argument : `'${argument.replaceAll("'", `'\\''`)}'`;
}

export interface DriftedInstance {
  readonly stateDirectory: string;
  /** The state directory is removed on exit. */
  readonly temporary: boolean;
  /** Arguments of this launch, so that the printed command opens the same instance. */
  readonly argv: readonly string[];
}

export function renderMigrationDrift(
  drifts: readonly MigrationDrift[],
  { stateDirectory, temporary, argv }: DriftedInstance,
): string {
  const lines = [
    "[dev] Migration drift: this state was written with other migrations than this build has.",
    ...drifts.flatMap(({ namespace, version, expected, actual }) => [
      `  ${namespace}, version ${version}`,
      `    expected ${expected}`,
      `    found    ${actual}`,
    ]),
    "These features stay unavailable until their state matches. Terminals keep working.",
  ];
  if (temporary) {
    lines.push("Start this instance again: its state is temporary, so the next one is new.");
    return lines.join("\n");
  }
  const resettable = drifts.filter(({ namespace }) => databasesOf([namespace]));
  for (const { namespace } of drifts.filter((drift) => !resettable.includes(drift)))
    lines.push(`No reset is known for ${namespace}. Its database is in ${stateDirectory}.`);
  const databases = databasesOf(resettable.map(({ namespace }) => namespace)) ?? [];
  if (databases.length === 0) return lines.join("\n");
  const flags = databases.flatMap((database) => {
    const drift = resettable.find(({ namespace }) => Object.hasOwn(database.namespaces, namespace));
    return drift ? ["--reset-state", drift.namespace] : [];
  });
  lines.push(
    "Press Ctrl+C, then delete the state and start again with:",
    "",
    `  ${["pnpm", "dev", ...withoutStateReset(argv), ...flags].map(shellQuote).join(" ")}`,
    "",
    "This deletes, without a copy:",
  );
  for (const database of databases)
    lines.push(
      `  ${join(stateDirectory, database.file)}`,
      ...describeContents(database).map((line) => `    ${line}`),
    );
  return lines.join("\n");
}

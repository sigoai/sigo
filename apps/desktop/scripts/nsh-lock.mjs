// The committed Cargo.lock of the NSH-generated Desktop workspace (ADR-0096 section 1).
// NSH 0.10.1 keeps an existing generated lock and never passes `--locked`, so seeding every
// generated workspace with the committed lock before an NSH command pins Sigo.app's Rust
// dependencies; comparing afterwards catches any crate NSH or cargo resolved differently.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = dirname(dirname(fileURLToPath(import.meta.url)));

export const COMMITTED_LOCK_PATH = join(APP_DIR, "Cargo.lock");

const UPDATE_HINT =
  "Run `pnpm --filter @sigo/desktop check` locally, which writes the new resolution back, then commit apps/desktop/Cargo.lock (ADR-0096).";

// NSH writes one workspace per mode: `rust` for run/dev/test, `rust-describe` for
// check/build/package. A staged app (the automation build) has its own pair.
function generatedLockPaths(appDir) {
  return ["rust", "rust-describe"].map((dir) => join(appDir, ".nsh", dir, "Cargo.lock"));
}

// Third-party packages only (entries with a `source`): path entries are the generated workspace's
// own crates, whose dependency lists NSH rewrites per mode (the feature-unifying hack crate).
function lockedCrates(lockText) {
  const crates = new Set();
  for (const entry of lockText.split(/^\[\[package\]\]$/m).slice(1)) {
    const field = (key) => new RegExp(`^${key} = "([^"]*)"$`, "m").exec(entry)?.[1];
    const name = field("name");
    const version = field("version");
    const source = field("source");
    if (name && version && source) crates.add(`${name} ${version} ${source}`);
  }
  return crates;
}

// `name version` of a `lockedCrates` key.
function label(key) {
  return key.split(" ").slice(0, 2).join(" ");
}

// The crate name of a drift line (`+ name version`).
function crateName(line) {
  return line.split(" ")[1] ?? "";
}

function crateDrift(committedText, generatedText) {
  const committed = lockedCrates(committedText);
  const generated = lockedCrates(generatedText);
  const removed = [...committed].filter((key) => !generated.has(key)).map((k) => `- ${label(k)}`);
  const added = [...generated].filter((key) => !committed.has(key)).map((k) => `+ ${label(k)}`);
  // By crate name; the stable sort keeps a removed version before its replacement.
  return [...removed, ...added].toSorted((a, b) => crateName(a).localeCompare(crateName(b)));
}

/** Whether two lock texts lock the same third-party crates. */
function sameCrates(aText, bText) {
  return crateDrift(aText, bText).length === 0;
}

/**
 * Runs `command` (an NSH invocation returning its exit status) for the app in `appDir` with
 * every generated workspace seeded from `committedLock`, then reconciles the generated locks:
 * in CI a crate drift fails the command; locally, after a successful command, the drifted lock is
 * written back for commit. A failed command never writes back, and generated locks that drifted
 * to different resolutions fail instead of letting the last one win.
 */
export function runWithCommittedLock(
  {
    appDir,
    committedLock = COMMITTED_LOCK_PATH,
    ci = Boolean(process.env.CI),
    report = console.error,
  },
  command,
) {
  const generated = generatedLockPaths(appDir);
  const hasCommitted = existsSync(committedLock);
  if (!hasCommitted && ci) {
    report(`The committed Desktop lock ${committedLock} is missing. ${UPDATE_HINT}`);
    return 1;
  }
  if (hasCommitted) {
    for (const lock of generated) {
      mkdirSync(dirname(lock), { recursive: true });
      copyFileSync(committedLock, lock);
    }
  }

  const status = command();

  const committedText = hasCommitted ? readFileSync(committedLock, "utf8") : "";
  const drifted = generated
    .filter((path) => existsSync(path))
    .map((lock) => {
      const text = readFileSync(lock, "utf8");
      return { lock, text, drift: crateDrift(committedText, text) };
    })
    .filter(({ drift }) => drift.length > 0);
  if (drifted.length === 0) return status;

  if (ci) {
    for (const { lock, drift } of drifted) {
      report(
        `${lock} resolved different crates than the committed ${committedLock}:\n${drift.join("\n")}\n${UPDATE_HINT}`,
      );
    }
    return status !== 0 ? status : 1;
  }
  if (status !== 0) {
    for (const { lock, drift } of drifted) {
      report(
        `${lock} resolved different crates than ${committedLock}, which was not updated because the NSH command failed (exit ${status}):\n${drift.join("\n")}\nFix the failure and rerun to update apps/desktop/Cargo.lock (ADR-0096).`,
      );
    }
    return status;
  }
  const [first, ...rest] = drifted;
  const disagreeing = rest.filter(({ text }) => !sameCrates(first.text, text));
  if (disagreeing.length > 0) {
    report(
      `The generated locks disagree, so ${committedLock} was not updated:\n${drifted
        .map(({ lock, drift }) => `${lock}:\n${drift.join("\n")}`)
        .join(
          "\n",
        )}\nAlign them (for example with \`cargo update --precise\` in one generated workspace), then rerun \`pnpm --filter @sigo/desktop check\` (ADR-0096).`,
    );
    return 1;
  }
  copyFileSync(first.lock, committedLock);
  report(
    `Updated ${committedLock} from ${first.lock}:\n${first.drift.join("\n")}\nReview and commit apps/desktop/Cargo.lock (ADR-0096).`,
  );
  return 0;
}

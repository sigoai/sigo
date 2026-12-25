// Quality gate: fail if schema changed without committing matching migrations.
// Copies committed migrations/ to a temp directory and runs drizzle-kit generate on the copy;
// any new or modified file in the copy means the schema and migrations have drifted.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const committed = join(app, "migrations");
// drizzle-kit prepends "./" to out, so it must be a relative path under the gitignored node_modules/.cache.
const cache = join(app, "node_modules", ".cache");
mkdirSync(cache, { recursive: true });
const scratch = mkdtempSync(join(cache, "sigo-migrations-"));

function snapshot(dir) {
  const files = new Map();
  for (const entry of readdirSync(dir, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(relative(dir, path), readFileSync(path, "utf8"));
  }
  return files;
}

try {
  cpSync(committed, scratch, { recursive: true });
  const drizzleKit = ["exec", "drizzle-kit"];
  const env = {
    ...process.env,
    // Read the schema from source: drizzle-kit resolves the workspace packages as CommonJS, which dist does not export.
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --conditions=@sigo/source`.trim(),
    SIGO_MIGRATIONS_OUT: relative(app, scratch),
  };
  execFileSync("pnpm", [...drizzleKit, "check"], {
    cwd: app,
    env,
    stdio: "inherit",
  });
  const generated = execFileSync("pnpm", [...drizzleKit, "generate"], {
    cwd: app,
    env,
    encoding: "utf8",
    stdio: "pipe",
  });

  const before = snapshot(committed);
  const after = snapshot(scratch);
  const drift = [...after].filter(([path, text]) => before.get(path) !== text);
  if (drift.length) {
    console.error(
      "D1 schema is out of sync with apps/server/migrations. Run `pnpm --filter @sigo/server db:generate` and commit the changes:",
    );
    for (const [path] of drift) console.error(`  ${path}`);
    process.exit(1);
  }
  // drizzle-kit exits 0 when it cannot load the schema, so only its own verdict counts as a match.
  if (!generated.includes("No schema changes")) {
    console.error(`drizzle-kit did not compare the schema:\n${generated}`);
    process.exit(1);
  }
  console.log("D1 migrations match the schema.");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import { migrationFiles } from "./d1.ts";
import { startService } from "./service.ts";

// `pnpm dev:workspace` opens the same data directory on every run, so a second start must keep rows and skip old migrations.

test("a Service reopened on persisted data keeps rows and applies only missing migrations", async () => {
  const persistRoot = mkdtempSync(join(tmpdir(), "sigo-service-persistence-"));
  try {
    const latest = migrationFiles().at(-1) ?? "";
    const first = await startService({ persistRoot });
    try {
      const d1 = await first.d1();
      await d1.batch([
        d1.prepare("CREATE TABLE kept (value TEXT)"),
        d1.prepare("INSERT INTO kept VALUES ('before')"),
      ]);
    } finally {
      await first.dispose();
    }

    const second = await startService({ persistRoot });
    try {
      const d1 = await second.d1();
      expect((await d1.prepare("SELECT value FROM kept").all()).results).toEqual([
        { value: "before" },
      ]);
      const last = await d1
        .prepare("SELECT name FROM d1_migrations ORDER BY name DESC LIMIT 1")
        .first();
      expect(last).toEqual({ name: latest });
    } finally {
      await second.dispose();
    }
  } finally {
    rmSync(persistRoot, { recursive: true, force: true });
  }
});

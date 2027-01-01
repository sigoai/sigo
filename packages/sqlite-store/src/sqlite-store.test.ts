import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, test } from "vitest";

import {
  type DurableObjectSqliteStorage,
  type DurableObjectSqlValue,
  migrationSetsAt,
  type NamespaceMigrationSet,
  openDurableObjectSqliteStore,
  openNodeSqliteStore,
  openSqliteReader,
  runNamespaceMigrations,
  SqliteMigrationError,
  SqlitePrefixViolationError,
} from "./index.ts";

const localDrivers = [
  { name: "node", open: openNodeSqliteStore },
  ...(process.versions.bun
    ? [{ name: "bun", open: (await import("./bun-driver.ts")).openBunSqliteStore }]
    : []),
];

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sigo-sqlite-store-"));
  tempDirs.push(dir);
  return dir;
}

/** Structural Cloudflare Durable Object SQLite shim backed by real SQLite for conformance tests. */
function createFakeDurableObjectStorage(): {
  storage: DurableObjectSqliteStorage;
  close: () => void;
} {
  const db = new DatabaseSync(":memory:");
  let inTx = false;
  const storage: DurableObjectSqliteStorage = {
    sql: {
      exec(query: string, ...bindings: DurableObjectSqlValue[]) {
        const trimmed = query.trim();
        const stmt = db.prepare(trimmed);
        const normalized = bindings.map((value) =>
          value instanceof ArrayBuffer ? new Uint8Array(value) : value,
        );
        const returnsRows = /^(?:SELECT|PRAGMA|WITH|EXPLAIN)\b/i.test(trimmed);
        let rows: Record<string, DurableObjectSqlValue>[] = [];
        let rowsWritten = 0;
        if (returnsRows) {
          rows = stmt.all(...normalized) as Record<string, DurableObjectSqlValue>[];
        } else {
          const result = stmt.run(...normalized);
          rowsWritten = Number(result.changes);
        }
        let cursor = 0;
        return {
          rowsWritten,
          next() {
            if (cursor >= rows.length) return { done: true };
            const value = rows[cursor++];
            if (!value) return { done: true };
            return { done: false, value };
          },
          toArray() {
            return rows.slice();
          },
        };
      },
    },
    transactionSync<T>(closure: () => T): T {
      if (inTx) return closure();
      db.exec("BEGIN IMMEDIATE");
      inTx = true;
      try {
        const value = closure();
        db.exec("COMMIT");
        return value;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      } finally {
        inTx = false;
      }
    },
  };
  return { storage, close: () => db.close() };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe.each(localDrivers)("$name SQLite store", ({ name, open }) => {
  test("runs independent per-namespace migrations idempotently and coordinates multi-repository transactions", () => {
    const dir = createTempDir();
    const dbPath = join(dir, "state", "books.sqlite");
    const store = open(dbPath, { privateDir: true });

    try {
      expect(store.driver).toBe(name);
      expect(statSync(join(dir, "state")).mode & 0o077).toBe(0);

      const booksMigrations: NamespaceMigrationSet = {
        namespace: "books",
        prefix: "book_",
        migrations: [
          {
            version: 1,
            name: "create_books",
            sql: `
              CREATE TABLE book_profiles (id TEXT PRIMARY KEY, name TEXT NOT NULL);
              CREATE INDEX book_profiles_name_idx ON book_profiles (name);
            `,
          },
          {
            version: 2,
            name: "add_book_notes",
            sql: `
              CREATE TABLE book_notes (id TEXT PRIMARY KEY, book_id TEXT NOT NULL, body TEXT NOT NULL);
              CREATE TRIGGER book_notes_touch AFTER INSERT ON book_notes BEGIN
                SELECT 1;
              END;
            `,
          },
        ],
      };

      const genresMigrations: NamespaceMigrationSet = {
        namespace: "genres",
        prefix: "genre_",
        migrations: [
          {
            version: 1,
            name: "create_genres",
            sql: `CREATE TABLE genre_catalog (id TEXT PRIMARY KEY, book_id TEXT NOT NULL, title TEXT NOT NULL);`,
          },
        ],
      };

      const firstRun = runNamespaceMigrations(store, [booksMigrations, genresMigrations]);
      expect(firstRun.applied).toEqual([
        { namespace: "books", version: 1, name: "create_books" },
        { namespace: "books", version: 2, name: "add_book_notes" },
        { namespace: "genres", version: 1, name: "create_genres" },
      ]);

      // Re-running is idempotent.
      const secondRun = runNamespaceMigrations(store, [booksMigrations, genresMigrations]);
      expect(secondRun.applied).toEqual([]);

      // Multi-repository atomic commit across book_ and genre_ tables in one transaction.
      store.transaction((tx) => {
        tx.run("INSERT INTO book_profiles (id, name) VALUES (?, ?)", "b1", "Repo Book");
        tx.run(
          "INSERT INTO genre_catalog (id, book_id, title) VALUES (?, ?, ?)",
          "s1",
          "b1",
          "PR Review",
        );
      });

      expect(store.get("SELECT id, name FROM book_profiles WHERE id = ?", "b1")).toEqual({
        id: "b1",
        name: "Repo Book",
      });
      expect(store.get("SELECT id, title FROM genre_catalog WHERE id = ?", "s1")).toEqual({
        id: "s1",
        title: "PR Review",
      });

      // Rolling back a multi-repository transaction undoes writes across every table.
      expect(() =>
        store.transaction((tx) => {
          tx.run("INSERT INTO book_profiles (id, name) VALUES (?, ?)", "b2", "Temp Book");
          tx.run(
            "INSERT INTO genre_catalog (id, book_id, title) VALUES (?, ?, ?)",
            "s2",
            "b2",
            "Should Roll Back",
          );
          throw new Error("simulated cross-context failure");
        }),
      ).toThrow("simulated cross-context failure");

      expect(store.get("SELECT id FROM book_profiles WHERE id = ?", "b2")).toBeUndefined();
      expect(store.get("SELECT id FROM genre_catalog WHERE id = ?", "s2")).toBeUndefined();

      // Nested savepoint rollback leaves outer transaction intact.
      store.transaction((tx) => {
        tx.run("INSERT INTO book_profiles (id, name) VALUES (?, ?)", "b3", "Outer Book");
        expect(() =>
          store.transaction((nested) => {
            nested.run("INSERT INTO book_profiles (id, name) VALUES (?, ?)", "b4", "Inner Book");
            throw new Error("inner abort");
          }),
        ).toThrow("inner abort");
      });

      expect(store.get("SELECT id FROM book_profiles WHERE id = ?", "b3")).toEqual({ id: "b3" });
      expect(store.get("SELECT id FROM book_profiles WHERE id = ?", "b4")).toBeUndefined();
    } finally {
      store.close();
    }
  });

  test("rejects table, index, and trigger prefix violations and rolls back the offending migration", () => {
    const store = open(":memory:");
    try {
      const badTable: NamespaceMigrationSet = {
        namespace: "books",
        prefix: "book_",
        migrations: [
          {
            version: 1,
            name: "rogue_table",
            sql: "CREATE TABLE rogue_items (id TEXT PRIMARY KEY);",
          },
        ],
      };

      expect(() => runNamespaceMigrations(store, [badTable])).toThrow(SqlitePrefixViolationError);
      // Rolled back cleanly: neither the rogue table nor the migration row remains.
      expect(
        store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'rogue_items'"),
      ).toBeUndefined();
      expect(store.all("SELECT namespace, version FROM schema_migrations")).toEqual([]);

      const badIndex: NamespaceMigrationSet = {
        namespace: "genres",
        prefix: "genre_",
        migrations: [
          {
            version: 1,
            name: "bad_index",
            sql: `
              CREATE TABLE genre_items (id TEXT PRIMARY KEY, slug TEXT NOT NULL);
              CREATE INDEX wrong_slug_idx ON genre_items (slug);
            `,
          },
        ],
      };
      expect(() => runNamespaceMigrations(store, [badIndex])).toThrow(SqlitePrefixViolationError);
      expect(
        store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'genre_items'"),
      ).toBeUndefined();

      const badTrigger: NamespaceMigrationSet = {
        namespace: "loans",
        prefix: "loan_",
        migrations: [
          {
            version: 1,
            name: "bad_trigger",
            sql: `
              CREATE TABLE loan_jobs (id TEXT PRIMARY KEY);
              CREATE TRIGGER wrong_trigger AFTER INSERT ON loan_jobs BEGIN SELECT 1; END;
            `,
          },
        ],
      };
      expect(() => runNamespaceMigrations(store, [badTrigger])).toThrow(SqlitePrefixViolationError);
      expect(
        store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'loan_jobs'"),
      ).toBeUndefined();
    } finally {
      store.close();
    }
  });

  test("allows the exact primary table during migration and on subsequent startup", () => {
    const store = open(":memory:");
    try {
      const migrationSet: NamespaceMigrationSet = {
        namespace: "tasks",
        prefix: "task_",
        primaryTable: "tasks",
        migrations: [
          { version: 1, name: "init", sql: "CREATE TABLE tasks (id TEXT PRIMARY KEY);" },
          {
            version: 2,
            name: "invalid_index",
            sql: "CREATE INDEX tasks_by_id ON tasks (id);",
          },
        ],
      };

      expect(() => runNamespaceMigrations(store, [migrationSet])).toThrow(/index:tasks_by_id/);
      const valid = { ...migrationSet, migrations: migrationSet.migrations.slice(0, 1) };
      expect(runNamespaceMigrations(store, [valid]).applied).toEqual([]);

      store.exec("CREATE TABLE tasks_archive (id TEXT PRIMARY KEY);");
      expect(() => runNamespaceMigrations(store, [valid])).toThrow(/table:tasks_archive/);
    } finally {
      store.close();
    }
  });

  test.each(["", "0tasks", "Tasks", "workspace-tasks", "sqlite_tasks", "schema_migrations"])(
    "rejects the invalid primary table name %j",
    (primaryTable) => {
      const store = open(":memory:");
      try {
        expect(() =>
          runNamespaceMigrations(store, [
            { namespace: "tasks", prefix: "task_", primaryTable, migrations: [] },
          ]),
        ).toThrow(/Invalid SQLite primary table/);
      } finally {
        store.close();
      }
    },
  );

  test.each([
    ["tasks", "tasks"],
    ["project_tasks", "projects"],
    ["tasks", "task_projects"],
  ])("rejects overlapping ownership for %s and %s", (taskTable, projectTable) => {
    const store = open(":memory:");
    try {
      expect(() =>
        runNamespaceMigrations(store, [
          { namespace: "tasks", prefix: "task_", primaryTable: taskTable, migrations: [] },
          { namespace: "projects", prefix: "project_", primaryTable: projectTable, migrations: [] },
        ]),
      ).toThrow(/Overlapping SQLite/);
    } finally {
      store.close();
    }
  });

  test("rejects overlapping prefixes and stray unowned tables at startup", () => {
    const store = open(":memory:");
    try {
      expect(() =>
        runNamespaceMigrations(store, [
          { namespace: "books", prefix: "book_", migrations: [] },
          { namespace: "book-extra", prefix: "book_extra_", migrations: [] },
        ]),
      ).toThrow(SqliteMigrationError);

      // Simulate a pre-existing rogue table left outside registered namespaces.
      store.exec("CREATE TABLE stray_table (id TEXT PRIMARY KEY)");
      expect(() =>
        runNamespaceMigrations(store, [
          {
            namespace: "books",
            prefix: "book_",
            migrations: [
              { version: 1, name: "init", sql: "CREATE TABLE book_state (id TEXT PRIMARY KEY);" },
            ],
          },
        ]),
      ).toThrow(SqlitePrefixViolationError);
    } finally {
      store.close();
    }
  });

  test("preserves safe integers and rejects reads that would silently round a SQLite integer", () => {
    const store = open(":memory:");
    try {
      expect(store.get("SELECT 9007199254740991 AS value")).toEqual({ value: 9007199254740991 });
      expect(() => store.get("SELECT 9007199254740993 AS value")).toThrow(RangeError);
      expect(() => store.all("SELECT -9007199254740993 AS value")).toThrow(RangeError);
    } finally {
      store.close();
    }
  });

  test("persists bound values and applies the same file-backed connection options", () => {
    const path = join(createTempDir(), "state.sqlite");
    const store = open(path, { busyTimeoutMs: 250 });
    const blob = new Uint8Array([0, 65, 255]);
    try {
      expect(store.get("PRAGMA busy_timeout")).toEqual({ timeout: 250 });
      expect(store.get("PRAGMA journal_mode")).toEqual({ journal_mode: "wal" });
      store.exec(`
        CREATE TABLE parent (id INTEGER PRIMARY KEY, body BLOB, note TEXT);
        CREATE TABLE child (parent_id INTEGER REFERENCES parent (id));
      `);
      const inserted = store.run("INSERT INTO parent (body, note) VALUES (?, ?)", blob, null);
      expect(inserted).toEqual({ changes: 1, lastInsertRowid: 1 });
      expect(() => store.run("INSERT INTO child VALUES (?)", 9)).toThrow(
        "FOREIGN KEY constraint failed",
      );
    } finally {
      store.close();
    }

    const reopened = open(path);
    try {
      expect(reopened.all("SELECT * FROM parent WHERE id = ?", 1n)).toEqual([
        { id: 1, body: blob, note: null },
      ]);
    } finally {
      reopened.close();
    }
  });
});

describe("Durable Object SQLite store", () => {
  test("runs identical namespaced migrations, prefix enforcement, and atomic transactions over Durable Object SQLite", () => {
    const { storage, close } = createFakeDurableObjectStorage();
    const store = openDurableObjectSqliteStore(storage);
    try {
      expect(store.driver).toBe("durable-object");

      const cloudSet: NamespaceMigrationSet = {
        namespace: "cloud-environments",
        prefix: "cloud_env_",
        migrations: [
          {
            version: 1,
            name: "create_host_state",
            sql: `
              CREATE TABLE cloud_env_hosts (id TEXT PRIMARY KEY, status TEXT NOT NULL);
              CREATE INDEX cloud_env_hosts_status_idx ON cloud_env_hosts (status);
            `,
          },
        ],
      };

      const result = runNamespaceMigrations(store, [cloudSet]);
      expect(result.applied).toEqual([
        { namespace: "cloud-environments", version: 1, name: "create_host_state" },
      ]);

      store.transaction((tx) => {
        tx.run("INSERT INTO cloud_env_hosts (id, status) VALUES (?, ?)", "env-1", "Running");
      });
      expect(store.get("SELECT id, status FROM cloud_env_hosts WHERE id = ?", "env-1")).toEqual({
        id: "env-1",
        status: "Running",
      });

      expect(() =>
        store.transaction((tx) => {
          tx.run("INSERT INTO cloud_env_hosts (id, status) VALUES (?, ?)", "env-2", "Waking");
          throw new Error("do rollback");
        }),
      ).toThrow("do rollback");
      expect(store.get("SELECT id FROM cloud_env_hosts WHERE id = ?", "env-2")).toBeUndefined();

      expect(() =>
        runNamespaceMigrations(store, [
          cloudSet,
          {
            namespace: "bad-do",
            prefix: "bad_do_",
            migrations: [
              {
                version: 1,
                name: "bad",
                sql: "CREATE TABLE unprefixed_do (id TEXT PRIMARY KEY);",
              },
            ],
          },
        ]),
      ).toThrow(SqlitePrefixViolationError);
    } finally {
      store.close();
      close();
    }
  });

  test("ignores Cloudflare Durable Object internal _cf_* tables during prefix checks", () => {
    const store = openNodeSqliteStore(":memory:");
    try {
      store.exec("CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB)");
      store.exec("CREATE TABLE _cf_METADATA (key TEXT PRIMARY KEY, value TEXT)");
      const result = runNamespaceMigrations(store, [
        {
          namespace: "collab-room",
          prefix: "collab_",
          migrations: [
            {
              version: 1,
              name: "init",
              sql: "CREATE TABLE collab_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
            },
          ],
        },
      ]);
      expect(result.applied).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  test("times migrations and reports progress only when elapsed time exceeds threshold", () => {
    const store = openNodeSqliteStore(":memory:");
    try {
      let currentMs = 1_000;
      const events: Array<{ namespace: string; version: number; elapsedMs: number }> = [];
      const set: NamespaceMigrationSet = {
        namespace: "books",
        prefix: "book_",
        migrations: [
          {
            version: 1,
            name: "fast_init",
            sql: () => {
              currentMs += 500;
              return "CREATE TABLE book_fast (id TEXT PRIMARY KEY);";
            },
          },
          {
            version: 2,
            name: "slow_backfill",
            sql: () => {
              currentMs += 2_100;
              return "CREATE TABLE book_slow (id TEXT PRIMARY KEY);";
            },
          },
        ],
      };

      const report = runNamespaceMigrations(store, [set], {
        now: () => currentMs,
        progressThresholdMs: 2_000,
        onProgress: (event) => events.push(event),
      });
      expect(report.applied).toHaveLength(2);
      expect(report.durationMs).toBe(2_600);
      // Fast first migration (500 ms) stays silent; slow second migration crossing 2000 ms emits progress.
      expect(events).toEqual([
        expect.objectContaining({ namespace: "books", version: 2, elapsedMs: 2_600 }),
      ]);
    } finally {
      store.close();
    }
  });
});

describe("SQLite reader", () => {
  test("reads a closed WAL database without sidecar files and rejects writes", () => {
    const directory = mkdtempSync(join(tmpdir(), "sigo-sqlite-reader-"));
    try {
      const path = join(directory, "closed.sqlite");
      {
        using writer = new DatabaseSync(path);
        writer.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (x); INSERT INTO t VALUES (1);");
      }
      expect(existsSync(`${path}-wal`)).toBe(false);
      using reader = openSqliteReader(path);
      expect(reader.prepare("SELECT count(*) AS count FROM t").get()).toEqual({ count: 1 });
      expect(() => reader.exec("INSERT INTO t VALUES (2)")).toThrow(/readonly/i);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("never creates a missing database", () => {
    const directory = mkdtempSync(join(tmpdir(), "sigo-sqlite-reader-"));
    try {
      const path = join(directory, "missing.sqlite");
      expect(() => openSqliteReader(path)).toThrow(/ENOENT/);
      expect(existsSync(path)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("migrationSetsAt", () => {
  const set = (namespace: string, ...names: string[]): NamespaceMigrationSet => ({
    namespace,
    prefix: `${namespace}_`,
    migrations: names.map((name, index) => ({ version: (index + 1) * 2, name, sql: "SELECT 1;" })),
  });
  const sets = [set("books", "create", "rename", "index"), set("genres", "create")];
  const row = (namespace: string, version: number, name: string) => ({ namespace, version, name });

  test("keeps what had run and leaves out the later migrations and sets", () => {
    const earlier = migrationSetsAt(sets, [row("books", 4, "rename"), row("books", 2, "create")]);
    expect(earlier.map((it) => it.migrations.map(({ name }) => name))).toEqual([
      ["create", "rename"],
      [],
    ]);
  });

  test.each([
    ["an unknown name", [row("books", 2, "other")]],
    ["an unknown set", [row("authors", 2, "create")]],
    ["a gap", [row("books", 2, "create"), row("books", 6, "index")]],
    ["a newer migration", [row("genres", 2, "create"), row("genres", 4, "later")]],
    ["the same migration twice", [row("books", 2, "create"), row("books", 2, "create")]],
  ])("refuses %s", (_, applied) => {
    expect(() => migrationSetsAt(sets, applied)).toThrow(SqliteMigrationError);
  });
});

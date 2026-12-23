import {
  listAppliedMigrations,
  openNodeSqliteStore,
  runNamespaceMigrations,
  type NamespaceMigrationSet,
} from "@sigo/sqlite-store";
import { expect, test } from "vitest";

import { WORKSPACE_SYNC_CONTRACT_VERSION } from "../contract/sync-contract-version.ts";
import {
  contractHistoryMigrationName,
  WORKSPACE_STORE_KERNEL_MIGRATIONS,
} from "./workspace-store-kernel-migrations.ts";
import { WorkspaceStoreKernel, type WorkspaceContentModule } from "./workspace-store-kernel.ts";

// The pre-extraction migrations are kept here independently of the current schema.
const legacySchema: NamespaceMigrationSet = {
  namespace: "workspace-store",
  prefix: "ws_",
  migrations: [
    {
      version: 1,
      name: "create_workspace_store_kernel",
      sql: `
        CREATE TABLE ws_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE ws_roster (
          account_id TEXT PRIMARY KEY,
          role TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE ws_counters (
          name TEXT PRIMARY KEY,
          value INTEGER NOT NULL
        );

        CREATE TABLE ws_changes (
          seq INTEGER PRIMARY KEY,
          collection TEXT NOT NULL,
          op TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          payload TEXT,
          actor_account_id TEXT,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX ws_changes_created_at_idx ON ws_changes (created_at);

        CREATE TABLE ws_mutations (
          mutation_id TEXT PRIMARY KEY,
          mutation_type TEXT NOT NULL,
          actor_account_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          result_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX ws_mutations_created_at_idx ON ws_mutations (created_at);

        CREATE TABLE ws_rooms (
          room_id TEXT PRIMARY KEY,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX ws_rooms_entity_idx ON ws_rooms (entity_type, entity_id);

        CREATE TABLE ws_alarms (
          owner TEXT PRIMARY KEY,
          scheduled_at INTEGER NOT NULL
        );
      `,
    },
    {
      version: 2,
      name: "add_ws_roster_display_name",
      sql: `
        ALTER TABLE ws_roster ADD COLUMN display_name TEXT;
      `,
    },
    {
      version: 3,
      name: "add_mutation_changes_json",
      sql: `
        ALTER TABLE ws_mutations ADD COLUMN changes_json TEXT NOT NULL DEFAULT '[]';
      `,
    },
    {
      version: 4,
      name: "add_ws_rooms_is_open",
      sql: `
        ALTER TABLE ws_rooms ADD COLUMN is_open INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX ws_rooms_open_idx ON ws_rooms (is_open);
      `,
    },
    {
      version: 5,
      name: "add_ws_rooms_generation",
      sql: `
        ALTER TABLE ws_rooms ADD COLUMN generation INTEGER NOT NULL DEFAULT 1;
      `,
    },
  ],
};

const notesModule: WorkspaceContentModule = {
  name: "notes",
  readSnapshot: () => [{ collection: "notes", items: ["first", "second"] }],
  mutations: {
    "notes.create": (ctx, payload) => {
      ctx.emitChange({ collection: "notes", op: "upsert", entityId: ctx.mutationId, payload });
      return payload;
    },
  },
};

function openStoreBeforeContractVersions() {
  const store = openNodeSqliteStore(":memory:");
  runNamespaceMigrations(store, [legacySchema], { now: () => 1_000 });
  store.exec(`
    INSERT INTO ws_meta VALUES
      ('workspace_id', 'ws-1'), ('workspace_key', 'TEAM'), ('roster_version', '3'), ('seq', '2');
    INSERT INTO ws_roster (account_id, role, updated_at, display_name)
      VALUES ('owner-1', 'owner', 1000, 'Owner');
    INSERT INTO ws_changes VALUES
      (1, 'notes', 'upsert', 'n1', '"first"', 'owner-1', 1000),
      (2, 'notes', 'upsert', 'n2', '"second"', 'owner-1', 1001);
    INSERT INTO ws_mutations VALUES ('mutation-2', 'notes.create', 'owner-1', 2, '"second"', 1001,
      '[{"seq":2,"collection":"notes","op":"upsert","entityId":"n2","payload":"second","actorAccountId":"owner-1","createdAt":1001}]');
    INSERT INTO ws_rooms (room_id, entity_type, entity_id, created_at, is_open, generation)
      VALUES ('room-1', 'note', 'n2', 1001, 1, 4);
  `);
  return store;
}

test("keeps Workspace data and mutation receipts from before contract versions", async () => {
  const store = openStoreBeforeContractVersions();
  try {
    const kernel = new WorkspaceStoreKernel({ store, modules: [notesModule], now: () => 1100 });
    expect(kernel.getRosterVersion()).toBe(3);
    expect(kernel.listRooms({ openOnly: true })).toMatchObject([
      { roomId: "room-1", generation: 4 },
    ]);
    // The write is not applied twice, and its row in the old shape is not sent again.
    expect(
      await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "mutation-2",
        type: "notes.create",
        payload: null,
      }),
    ).toMatchObject({ deduplicated: true, seq: 2, result: "second", changes: [] });
  } finally {
    store.close();
  }
});

test("sends a snapshot instead of changes written before the contract version", async () => {
  const store = openStoreBeforeContractVersions();
  try {
    const kernel = new WorkspaceStoreKernel({ store, modules: [notesModule], now: () => 1100 });
    const pull = (sinceSeq: number) => kernel.pull({ accountId: "owner-1", sinceSeq });

    expect(await pull(1)).toMatchObject({
      mode: "snapshot",
      workspaceKey: "TEAM",
      role: "owner",
      seq: 2,
      collections: [{ collection: "notes", items: ["first", "second"] }],
    });
    expect(await pull(2)).toMatchObject({ mode: "delta", seq: 2, changes: [] });

    await kernel.executeMutation({
      accountId: "owner-1",
      mutationId: "mutation-3",
      type: "notes.create",
      payload: "third",
    });
    expect(await pull(1)).toMatchObject({ mode: "snapshot", seq: 3 });
    expect(await pull(2)).toMatchObject({
      mode: "delta",
      seq: 3,
      changes: [{ seq: 3, entityId: "mutation-3", payload: "third" }],
    });
  } finally {
    store.close();
  }
});

test("moves history to a contract version once", async () => {
  const store = openStoreBeforeContractVersions();
  try {
    const open = () => new WorkspaceStoreKernel({ store, modules: [notesModule], now: () => 1100 });
    const kernel = open();
    await kernel.executeMutation({
      accountId: "owner-1",
      mutationId: "mutation-3",
      type: "notes.create",
      payload: "third",
    });
    const applied = listAppliedMigrations(store);

    // Reopening after a restart keeps the changes written under the current version.
    expect(await open().pull({ accountId: "owner-1", sinceSeq: 2 })).toMatchObject({
      mode: "delta",
      changes: [{ seq: 3, payload: "third" }],
    });
    expect(listAppliedMigrations(store)).toEqual(applied);

    // Running the statements again on migrated history leaves a store that still serves snapshots.
    const historyMigration = WORKSPACE_STORE_KERNEL_MIGRATIONS.migrations.find(
      ({ name }) => name === contractHistoryMigrationName(2),
    );
    if (!historyMigration) throw new Error("Expected the history migration.");
    store.exec(historyMigration.sql);
    store.exec(historyMigration.sql);
    expect(await open().pull({ accountId: "owner-1", sinceSeq: 2 })).toMatchObject({
      mode: "snapshot",
      seq: 3,
    });
  } finally {
    store.close();
  }
});

test("moves retained history for every contract version since the first", () => {
  const names = WORKSPACE_STORE_KERNEL_MIGRATIONS.migrations.map(({ name }) => name);
  const raisedVersions = Array.from(
    { length: WORKSPACE_SYNC_CONTRACT_VERSION - 1 },
    (_, index) => index + 2,
  );
  expect(names).toEqual(expect.arrayContaining(raisedVersions.map(contractHistoryMigrationName)));
});

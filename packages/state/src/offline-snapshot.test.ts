import { describe, expect, it } from "vitest";

import {
  decodeOfflineSnapshot,
  encodeOfflineSnapshot,
  OFFLINE_SNAPSHOT_SCHEMA_VERSION,
  offlineSnapshotKey,
  offlineSnapshotMatches,
  offlineSnapshotTtl,
} from "./offline-snapshot.ts";

const scope = {
  origin: "https://sigo.example",
  accountId: "shared-account",
  environmentId: "environment",
};
const cursor = { generation: "12345678-1234-4234-8234-123456789abc", seq: 3 };

describe("offline snapshot records", () => {
  it("commits display state and its cursor in one scoped record", () => {
    const value = { name: "My computer" };
    const record = encodeOfflineSnapshot(value, 400, cursor, 100);
    expect(JSON.parse(record!)).toMatchObject({ schemaVersion: OFFLINE_SNAPSHOT_SCHEMA_VERSION });
    expect(decodeOfflineSnapshot(record!, 400, 100)).toEqual({ value, cursor, savedAt: 100 });
    expect(offlineSnapshotKey(scope, "environment")).not.toBe(
      offlineSnapshotKey({ ...scope, origin: "https://other.example" }, "environment"),
    );
    expect(offlineSnapshotKey(scope, "environment")).not.toBe(
      offlineSnapshotKey({ ...scope, accountId: "different-account" }, "environment"),
    );
    expect(offlineSnapshotKey(scope, "environment")).not.toBe(
      offlineSnapshotKey({ ...scope, environmentId: "different-environment" }, "environment"),
    );
  });

  it("rejects legacy v1 records without the current schema version so upgrades rebuild cleanly", () => {
    const legacyUnversioned = JSON.stringify({
      savedAt: 100,
      cursor,
      value: { name: "My computer" },
    });
    const legacyV1 = JSON.stringify({
      schemaVersion: 1,
      savedAt: 100,
      cursor,
      value: { name: "My computer" },
    });
    expect(OFFLINE_SNAPSHOT_SCHEMA_VERSION).toBe(2);
    expect(decodeOfflineSnapshot(legacyUnversioned, 400, 100)).toBeUndefined();
    expect(decodeOfflineSnapshot(legacyV1, 400, 100)).toBeUndefined();
  });

  it("rejects records beyond their byte and time budgets", () => {
    const value = { name: "界".repeat(30) };
    expect(encodeOfflineSnapshot(value, 100, cursor, 100)).toBeUndefined();
    const record = encodeOfflineSnapshot(value, 400, cursor, 100)!;
    expect(decodeOfflineSnapshot(record, 100, 100)).toBeUndefined();
    expect(decodeOfflineSnapshot(record, 400, 99)).toBeUndefined();
    expect(decodeOfflineSnapshot(record, 400, 100 + offlineSnapshotTtl)).toBeUndefined();
  });

  it("uses a cursor only when validation preserves all data regardless of object key order", () => {
    expect(offlineSnapshotMatches({ name: "a", tabs: [1, 2] }, { tabs: [1, 2], name: "a" })).toBe(
      true,
    );
    expect(offlineSnapshotMatches({ name: "a" }, { name: "a", terminalBytes: "omitted" })).toBe(
      false,
    );
    expect(offlineSnapshotMatches({ tabs: [1, 2] }, { tabs: [2, 1] })).toBe(false);
  });
});

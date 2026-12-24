import "fake-indexeddb/auto";
import { offlineSnapshotTtl } from "@sigo/state";
import { afterEach, expect, test, vi } from "vitest";

import {
  eraseWebOfflineSnapshots,
  readWebSnapshot,
  webSnapshotEnvironments,
  writeWebSnapshot,
} from "./offline-snapshot-db.ts";

const origin = "https://sigo.example";
const accountId = "account";
const scope = (environmentId: string) => ({ origin, accountId, environmentId });

afterEach(async () => {
  vi.restoreAllMocks();
  await eraseWebOfflineSnapshots({ origin });
});

test("a copy of an Inbox names its computer for seven days, then is deleted", async () => {
  await writeWebSnapshot(scope("old"), "inbox", "agents");
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + offlineSnapshotTtl - 1_000);
  await writeWebSnapshot(scope("new"), "inbox", "agents");
  expect(await webSnapshotEnvironments(origin, accountId)).toHaveLength(2);

  vi.mocked(Date.now).mockReturnValue(now + offlineSnapshotTtl + 1_000);
  expect(await webSnapshotEnvironments(origin, accountId)).toEqual(["new"]);
  expect(await readWebSnapshot(scope("old"), "inbox")).toBeUndefined();
  expect(await readWebSnapshot(scope("new"), "inbox")).toBe("agents");
});

test("signing out deletes the Inbox copy of every computer; losing one deletes only its own", async () => {
  await writeWebSnapshot(scope("mac"), "inbox", "agents");
  await writeWebSnapshot(scope("vps"), "inbox", "agents");
  await eraseWebOfflineSnapshots({ origin, environmentId: "mac" });
  expect(await webSnapshotEnvironments(origin, accountId)).toEqual(["vps"]);
  await eraseWebOfflineSnapshots({ origin });
  expect(await webSnapshotEnvironments(origin, accountId)).toEqual([]);
  expect(await readWebSnapshot(scope("vps"), "inbox")).toBeUndefined();
});

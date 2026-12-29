import { describe, expect, it } from "vitest";

import type { Computer } from "../account/use-computers.ts";
import {
  MACBOOK,
  VPS,
  WORKTREES,
  type ComputerFixture,
} from "../dev/gallery/entries/feature-computers-fixtures.ts";
import type { ComputerRead } from "./computer-spaces-store.ts";
import { accountSpaces, spaceList } from "./space-list.ts";

const NOW = Date.parse("2026-12-29T12:00:00Z");

function listed(
  fixture: ComputerFixture,
  read: Partial<ComputerRead> = {},
  computer: Partial<Computer> = {},
) {
  const { name, directory, layouts, entries } = fixture;
  return spaceList({
    computers: [
      {
        id: name,
        name,
        publicKey: "",
        linkedAt: new Date(0),
        online: true,
        latencyMs: null,
        lastSeenAt: new Date(NOW - 3 * 60 * 60_000),
        ...computer,
      },
    ],
    reads: {
      [name]: {
        kind: "ready",
        directory,
        layouts,
        failedCoreIds: new Set(),
        loading: false,
        trouble: undefined,
        retry: () => undefined,
        ...read,
      },
    },
    entriesOf: () => entries,
    now: NOW,
  });
}
const names = (groups: ReturnType<typeof listed>) =>
  groups.map(({ name, rows }) => [name, rows.map((row) => row.name)]);

describe("the Spaces of a computer", () => {
  it("says of each Space what its agents do, the one that waits first", () => {
    expect(listed(MACBOOK)[0]?.rows.map(({ name, mark }) => [name, mark])).toEqual([
      ["sigo", "needs"],
      ["edgex-web", "working"],
      ["acme-app", undefined],
    ]);
  });

  it("puts worktrees under their Space, a Remote machine apart, and what no Space shows last", () => {
    const groups = listed(WORKTREES);
    expect(names(groups)).toEqual([
      ["MacBook Pro", ["edgex-web", "airdrop-pack", "mysterybox", "acme-app", "Not in a Space"]],
      ["vps-tokyo", ["service-api"]],
    ]);
    expect(groups[0]?.rows.map(({ kind, behind }) => [kind, behind])).toEqual([
      ["space", 0],
      ["worktree", 3],
      ["worktree", 3],
      ["space", 0],
      ["outside", 0],
    ]);
    expect(groups[1]?.machine).toBe(true);
  });

  it("keeps the last Spaces of a computer that is offline, and says so", () => {
    const [group] = listed(VPS, {}, { online: false });
    expect(group).toMatchObject({ off: true, access: undefined, loading: false });
    expect(group?.note).toContain("ffline");
    expect(group?.rows).toHaveLength(2);
  });

  it("says why a computer does not open, and only while it is online", () => {
    const closed = { kind: "waiting", directory: undefined, layouts: [] } as const;
    expect(listed(VPS, closed)[0]).toMatchObject({ note: "Needs approval", rows: [] });
    expect(listed(VPS, closed, { online: false })[0]?.access).toBeUndefined();
  });
});

it("knows the Space of each terminal", () => {
  const { spaces, spaceOf } = accountSpaces(["mac"], {
    mac: {
      kind: "ready",
      directory: MACBOOK.directory,
      layouts: MACBOOK.layouts,
      failedCoreIds: new Set(),
      loading: false,
      trouble: undefined,
      retry: () => undefined,
    },
  });
  expect(spaces.map(({ name }) => name)).toEqual(["sigo", "edgex-web", "acme-app"]);
  const [first] = MACBOOK.entries;
  const at = first!.reference;
  expect(
    spaceOf({ reference: { ...at, environmentId: "mac" } } as typeof first & object)?.name,
  ).toBe("sigo");
  expect(spaceOf({ reference: at } as typeof first & object)).toBeUndefined();
});

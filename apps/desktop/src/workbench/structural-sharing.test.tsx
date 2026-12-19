import { expect, test } from "nsh/test";

import { shareKeyedList, shareStructurally } from "./structural-sharing.ts";

interface SpaceRow {
  readonly spaceId: string;
  readonly displayName: string;
  readonly meta: {
    readonly branch: string | null;
    readonly behind: number | null;
  };
}

interface ComputerGroup {
  readonly environmentId: string;
  readonly name: string;
  readonly spaces: readonly SpaceRow[];
}

test("shareStructurally preserves identical object and nested subtree references", () => {
  const prev: ComputerGroup = {
    environmentId: "env-1",
    name: "MacBook Pro",
    spaces: [
      { spaceId: "sp-1", displayName: "sigo", meta: { branch: "main", behind: null } },
      { spaceId: "sp-2", displayName: "feat-ui", meta: { branch: "feat/ui", behind: 2 } },
    ],
  };

  // Deeply equal clone returns the exact previous root reference.
  const identicalClone: ComputerGroup = {
    environmentId: "env-1",
    name: "MacBook Pro",
    spaces: [
      { spaceId: "sp-1", displayName: "sigo", meta: { branch: "main", behind: null } },
      { spaceId: "sp-2", displayName: "feat-ui", meta: { branch: "feat/ui", behind: 2 } },
    ],
  };
  expect(shareStructurally(prev, identicalClone)).toBe(prev);

  // Updating only the second space reuses the first space's exact object reference.
  const updatedSecond: ComputerGroup = {
    environmentId: "env-1",
    name: "MacBook Pro",
    spaces: [
      { spaceId: "sp-1", displayName: "sigo", meta: { branch: "main", behind: null } },
      { spaceId: "sp-2", displayName: "feat-ui", meta: { branch: "feat/ui", behind: 3 } },
    ],
  };
  const shared = shareStructurally(prev, updatedSecond);
  expect(shared).not.toBe(prev);
  expect(shared.spaces[0]).toBe(prev.spaces[0]);
  expect(shared.spaces[0]?.meta).toBe(prev.spaces[0]?.meta);
  expect(shared.spaces[1]).not.toBe(prev.spaces[1]);
  expect(shared.spaces[1]?.meta.behind).toBe(3);
});

test("shareKeyedList preserves item references across reorders and insertions", () => {
  const prev: readonly SpaceRow[] = [
    { spaceId: "sp-1", displayName: "sigo", meta: { branch: "main", behind: null } },
    { spaceId: "sp-2", displayName: "docs", meta: { branch: "docs/adr", behind: 1 } },
  ];

  // Identical list returns exact previous array reference.
  const identical: readonly SpaceRow[] = [
    { spaceId: "sp-1", displayName: "sigo", meta: { branch: "main", behind: null } },
    { spaceId: "sp-2", displayName: "docs", meta: { branch: "docs/adr", behind: 1 } },
  ];
  expect(shareKeyedList(prev, identical, (s) => s.spaceId)).toBe(prev);

  // Inserting a new space at index 0 and reordering preserves previous unchanged row references.
  const reorderedAndInserted: readonly SpaceRow[] = [
    { spaceId: "sp-0", displayName: "new", meta: { branch: "feat/new", behind: null } },
    { spaceId: "sp-2", displayName: "docs", meta: { branch: "docs/adr", behind: 1 } },
    { spaceId: "sp-1", displayName: "sigo", meta: { branch: "main", behind: null } },
  ];
  const merged = shareKeyedList(prev, reorderedAndInserted, (s) => s.spaceId);
  expect(merged).not.toBe(prev);
  expect(merged.length).toBe(3);
  expect(merged[0]?.spaceId).toBe("sp-0");
  expect(merged[1]).toBe(prev[1]);
  expect(merged[2]).toBe(prev[0]);
});

test("12-pane steady-output QuickJS slice updates stay within Gate 9 frame and GC budget", () => {
  interface PaneChromeRow {
    readonly paneId: string;
    readonly title: string;
    readonly cwd: string;
    readonly progress: number | null;
    readonly agentState: string | null;
  }

  let panes: readonly PaneChromeRow[] = Array.from({ length: 12 }, (_, idx) => ({
    paneId: `pane-${idx}`,
    title: `Claude Code #${idx}`,
    cwd: `/Users/dev/sigo/worktree-${idx}`,
    progress: 0,
    agentState: idx % 3 === 0 ? "In progress" : "Idle",
  }));

  // Simulate 600 ticks (30s at 20 Hz = 50 ms coalesced title + frame progress updates across 12 panes).
  const durationsMs: number[] = [];
  let reusedCount = 0;
  let totalChecked = 0;

  for (let tick = 0; tick < 600; tick += 1) {
    const activePaneIdx = tick % 12;
    const next: PaneChromeRow[] = panes.map((row, idx) =>
      idx === activePaneIdx
        ? {
            paneId: row.paneId,
            title: `Claude Code #${idx} step ${tick}`,
            cwd: row.cwd,
            progress: (tick * 3) % 100,
            agentState: row.agentState,
          }
        : { ...row },
    );

    const t0 = performance.now();
    const merged = shareKeyedList(panes, next, (item) => item.paneId);
    const dt = performance.now() - t0;
    durationsMs.push(dt);

    for (let idx = 0; idx < 12; idx += 1) {
      if (idx !== activePaneIdx) {
        totalChecked += 1;
        if (merged[idx] === panes[idx]) {
          reusedCount += 1;
        }
      }
    }
    panes = merged;
  }

  durationsMs.sort((a, b) => a - b);
  const p50 = durationsMs[Math.floor(durationsMs.length * 0.5)] ?? 0;
  const p95 = durationsMs[Math.floor(durationsMs.length * 0.95)] ?? 0;
  const max = durationsMs[durationsMs.length - 1] ?? 0;
  const stallsOverFrame = durationsMs.filter((ms) => ms > 8.3).length;

  console.log(
    `[SIGO-1116 QuickJS 12-pane 600-tick] p50=${p50.toFixed(3)}ms p95=${p95.toFixed(3)}ms max=${max.toFixed(3)}ms stalls>8.3ms=${stallsOverFrame} reused=${reusedCount}/${totalChecked}`,
  );

  // Every unchanged pane subtree (11/12 per tick) must retain its exact previous JS object reference.
  expect(reusedCount).toBe(totalChecked);
  // Zero stalls > 1 frame at 120 Hz (8.3 ms), well within BASELINE-sigo-1058.md Gate 9.
  expect(stallsOverFrame).toBe(0);
  expect(p95).toBeLessThan(2.0);
});

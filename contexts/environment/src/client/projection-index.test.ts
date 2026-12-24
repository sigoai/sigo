import { expect, test } from "vitest";

import type { ProjectedTerminal } from "../contract.ts";
import { sameTopologyState } from "./projection-index.ts";
import {
  INITIAL_ENVIRONMENT_PROJECTION,
  type EnvironmentProjectionStoreState,
} from "./projection-store.ts";

function stateWith(...terminals: ProjectedTerminal[]): EnvironmentProjectionStoreState {
  const localCore = { state: "running", generation: 1, freshness: "fresh", lastSyncedAt: 1 };
  return {
    ...INITIAL_ENVIRONMENT_PROJECTION,
    projection: {
      revision: 1,
      generation: 1,
      localCore,
      machines: [],
      directory: {
        environmentId: "e1",
        name: "Computer",
        freshness: "fresh",
        cores: [{ coreId: "c1", name: "", freshness: "fresh", terminals }],
      },
    } as unknown as NonNullable<EnvironmentProjectionStoreState["projection"]>,
  };
}

const shell = { terminalId: "t1", title: "zsh", state: "live" } as ProjectedTerminal;
const scratch: ProjectedTerminal = { ...shell, scratch: { root: "/code/sigo" } };

test("a Scratch terminal that opens as a pane joins the lists, so the topology changes", () => {
  expect(sameTopologyState(stateWith(scratch), stateWith(shell))).toBe(false);
});

test("a new title or a busy Scratch leaves the topology as it was", () => {
  const busy = { ...scratch, scratch: { root: "/code/sigo", foregroundBusy: true } };
  expect(sameTopologyState(stateWith(scratch), stateWith(busy))).toBe(true);
  expect(sameTopologyState(stateWith(shell), stateWith({ ...shell, title: "vim" }))).toBe(true);
});

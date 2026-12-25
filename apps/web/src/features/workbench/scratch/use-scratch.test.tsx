import type { EnvironmentProjectionStoreState } from "@sigo/environment/client";
import { summonScratch } from "@sigo/terminals/client";
import type { TerminalDirectory } from "@sigo/terminals/contract";
import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { resolveEnvironmentSession } from "../../environment/environment-context.ts";
import { useEnvironmentTopology } from "../../environment/environment-projection.ts";
import { useScratch } from "./use-scratch.ts";

vi.mock("@sigo/terminals/client", async (original) => ({
  ...(await original<typeof import("@sigo/terminals/client")>()),
  summonScratch: vi.fn(),
}));
vi.mock("../../environment/environment-projection.ts", async (original) => ({
  ...(await original<typeof import("../../environment/environment-projection.ts")>()),
  useEnvironmentTopology: vi.fn(),
}));

type Core = TerminalDirectory["cores"][number];
type Terminal = Core["terminals"][number];

const { client } = resolveEnvironmentSession({
  service: new URL("https://service.example"),
  environmentId: "computer-1",
})!;
const reference = { environmentId: "computer-1", coreId: "core-1", terminalId: "s1" };

const core = (terminals: readonly object[] = []): Core => ({
  coreId: "core-1",
  name: "",
  freshness: "fresh",
  terminals: terminals as Terminal[],
});
const shell = (scratch?: object) => ({
  terminalId: "s1",
  title: "zsh",
  state: "live",
  ...(scratch && { scratch }),
});

function connection(state: Partial<EnvironmentProjectionStoreState>) {
  vi.mocked(useEnvironmentTopology).mockReturnValue({
    status: "ready",
    streamDisconnected: false,
    ...state,
  } as EnvironmentProjectionStoreState);
}

const show = (first: Core) =>
  renderHook(({ current }) => useScratch(client, current, "work", undefined), {
    initialProps: { current: first },
  });

test("Scratch does not open while the computer is offline, and says so", () => {
  connection({ streamDisconnected: true });
  const { result, rerender } = show(core());
  expect(result.current.unavailable).toBe("Computer offline");
  act(() => result.current.toggle());
  expect(result.current.open).toBe(false);
  expect(summonScratch).not.toHaveBeenCalled();
  connection({});
  rerender({ current: core() });
  expect(result.current.unavailable).toBeUndefined();
});

test("a Scratch that another device made a pane is forgotten here", async () => {
  connection({});
  vi.mocked(summonScratch).mockResolvedValue({ reference, root: "/code", name: "code" });
  const { result, rerender } = show(core());
  await act(async () => result.current.toggle());
  const session = () => result.current.scratch.store.getState().session;
  // Not listed yet, and then listed as Scratch: it stays.
  expect(session()?.reference).toEqual(reference);
  rerender({ current: core([shell({ root: "/code" })]) });
  expect(result.current.open).toBe(true);
  rerender({ current: core([shell()]) });
  expect(session()).toBeUndefined();
  expect(result.current.open).toBe(false);
});

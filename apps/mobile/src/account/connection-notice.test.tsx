import { act } from "react";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The stream itself is not part of this: it needs the native app.
vi.mock("../environment/environment-projection.ts", () => ({ useEnvironmentProjection: vi.fn() }));

import type { ComputerConnectionBanner } from "../environment/connection-scope.ts";
import { useComputerConnectionNotice } from "./use-computer.ts";

const LOST: ComputerConnectionBanner = {
  scope: "transport",
  title: "Could not reconnect",
  detail: "They will sync automatically once reconnected.",
  tone: "warning",
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function mount() {
  let notice: ReturnType<typeof useComputerConnectionNotice> | undefined;
  function Probe({ active }: { readonly active: boolean }) {
    notice = useComputerConnectionNotice(LOST, undefined, () => undefined, active);
    return null;
  }
  const root = createRoot();
  const show = (active: boolean) => act(() => root.render(<Probe active={active} />));
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  show(true);
  return { show, wait, title: () => notice?.connectionBanner?.title };
}

it("does not call a computer lost right after the app comes back from the background", () => {
  const { show, wait, title } = mount();
  wait(1_000);
  show(false);
  // Suspended for four minutes: iOS runs the overdue timers as soon as the app is back.
  wait(240_000);
  show(true);
  expect(title()).toBeUndefined();
  wait(3_000);
  expect(title()).toBe("Reconnecting…");
});

it("says that it could not reconnect after 30 seconds in front of the person", () => {
  const { wait, title } = mount();
  wait(29_000);
  expect(title()).toBe("Reconnecting…");
  wait(1_000);
  expect(title()).toBe("Could not reconnect");
});

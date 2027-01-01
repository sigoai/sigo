import { act } from "react";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Text: "Text", View: "View" }));
vi.mock("../ui/index.ts", () => ({ Spinner: "Spinner" }));
vi.mock("../platform/theme/elevation.ts", () => ({ useElevations: () => ({}) }));

import { ApproveThere } from "./approve-there.tsx";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("says what to press on the computer, and after a minute where else the request waits", () => {
  const root = createRoot({ textComponentTypes: ["Text"] });
  const show = (code: string) =>
    act(() => root.render(<ApproveThere computer="MacBook Pro" device="iPhone" code={code} />));
  const shown = () => JSON.stringify(root.container.toJSON());
  show("K7QM-2XFD");
  expect(shown()).toContain("Press Approve on MacBook Pro");
  expect(shown()).toContain("iPhone wants to connect");
  expect(shown()).not.toContain("sigo device approve");

  // A code that ran out is replaced, and the minute goes on.
  act(() => vi.advanceTimersByTime(50_000));
  show("WXYZ-2345");
  act(() => vi.advanceTimersByTime(10_000));
  expect(shown()).toContain("Nothing on MacBook Pro?");
  expect(shown()).toContain("under Devices");
  // A computer without a window has only its terminal (SIGO-1271).
  expect(shown()).toContain("sigo device approve");
  expect(shown()).toContain("WXYZ-2345");
  act(() => root.unmount());
});

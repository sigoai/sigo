import { renderHook } from "@testing-library/react";
import { expect, test } from "vitest";

import { useLastFailure } from "./last-failure.ts";

const refused = new Error("refused");

test("a list that cannot be read keeps saying so while it is asked again, and stops once it answers", () => {
  const read = renderHook(useLastFailure, {
    initialProps: { data: undefined as unknown, error: null as Error | null },
  });
  expect(read.result.current).toBeNull();
  read.rerender({ data: undefined, error: refused });
  expect(read.result.current).toBe(refused);
  read.rerender({ data: undefined, error: null });
  expect(read.result.current).toBe(refused);
  read.rerender({ data: [], error: null });
  expect(read.result.current).toBeNull();
});

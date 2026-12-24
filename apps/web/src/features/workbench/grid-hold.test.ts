import { expect, test, vi } from "vitest";

import { GridHold } from "./grid-hold.ts";

const grid = (cols: number) => ({ cols, rows: 24, cellWidth: 8, cellHeight: 16 });

test("a held size goes on once, when it is let go", () => {
  const send = vi.fn<(measured: ReturnType<typeof grid>) => void>();
  const hold = new GridHold(send);
  hold.measured(grid(80));
  hold.hold(true);
  hold.measured(grid(70));
  hold.measured(grid(60));
  expect(send.mock.calls).toEqual([[grid(80)]]);
  hold.hold(false);
  hold.hold(false);
  expect(send.mock.calls).toEqual([[grid(80)], [grid(60)]]);
});

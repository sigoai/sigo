import { expect, it } from "vitest";

import { HeldPtyGrid } from "./terminal-pty-grid.ts";

const grid = (cols: number) => ({ cols, rows: 30 });

it("recognizes the echoes of a layout that returns to an earlier size", () => {
  const pty = new HeldPtyGrid();
  for (const cols of [110, 120, 110]) pty.expect(grid(cols));
  for (const cols of [110, 120, 110]) {
    pty.observe(grid(cols), grid(110));
    expect(pty.strayed).toBe(false);
  }
  pty.observe(grid(80), grid(110));
  expect(pty.moved).toBe(true);
});

it("keeps following the layout while a size from before its take trails in", () => {
  const pty = new HeldPtyGrid();
  pty.expect(grid(110));
  pty.observe(grid(72), grid(110));
  expect(pty.moved).toBe(false);
  pty.observe(grid(110), grid(110));
  expect(pty.strayed).toBe(false);
});

it("is not moved while it does not hold control", () => {
  const pty = new HeldPtyGrid();
  pty.observe(grid(72), undefined);
  expect(pty.moved).toBe(false);
  pty.expect(grid(72));
  pty.observe(grid(80), grid(72));
  expect(pty.moved).toBe(true);
  pty.release();
  expect(pty.strayed).toBe(false);
});

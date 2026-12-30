import { describe, expect, test } from "vitest";

import { splitLayout } from "./split-layout.ts";

// Points of known windows: iPad 11-inch 834 x 1194, half of it 414 x 1194, iPhone 17 Pro Max on its side 956 x 440.
describe("the list beside what is open (rule T12)", () => {
  test("an iPad has both, upright too, and the list is as wide as on the board", () => {
    expect(splitLayout(1194, 834, false)).toEqual({ split: true, sidebarWidth: 360 });
    expect(splitLayout(834, 1194, false)).toEqual({ split: true, sidebarWidth: 360 });
    expect(splitLayout(740, 600, false)).toEqual({ split: true, sidebarWidth: 360 });
  });

  test("a narrow window is the phone", () => {
    expect(splitLayout(739, 1194, false)).toEqual({ split: false });
    expect(splitLayout(414, 1194, false)).toEqual({ split: false });
  });

  test("a phone on its side stays one page: its terminal needs the height and the width", () => {
    expect(splitLayout(956, 440, true)).toEqual({ split: false });
  });

  test("on an open iPhone Duo the line lies on the fold", () => {
    expect(splitLayout(890, 640, true)).toEqual({ split: true, sidebarWidth: 445 });
  });
});

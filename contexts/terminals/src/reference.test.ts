import { expect, test } from "vitest";

import { formatTerminalId } from "./reference.ts";

test("formats terminal IDs as local herdr-core addresses", () => {
  expect(formatTerminalId("t7")).toBe("t7");
  expect(formatTerminalId("t3", "vps")).toBe("vps/t3");
  expect(formatTerminalId("vps/t3", "vps")).toBe("vps/t3");
});

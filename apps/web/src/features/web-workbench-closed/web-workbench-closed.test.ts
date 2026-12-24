import { afterEach, describe, expect, it, test, vi } from "vitest";

import { atClosedWorkbench, webWorkbenchClosed } from "./web-workbench-closed.ts";

const at = (origin: string) => vi.stubGlobal("window", { location: { origin } });

afterEach(() => vi.unstubAllGlobals());

describe("webWorkbenchClosed", () => {
  it.each([
    ["https://sigo.sh", true],
    ["https://staging.sigo.sh", false],
    ["https://sigo.sh.example.com", false],
    ["https://www.sigo.sh", false],
    ["https://sigo.sh:8443", false],
    ["http://sigo.sh", false],
    ["http://127.0.0.1:5173", false],
    ["https://sigo.example.com", false],
  ])("%s: %s", (origin, closed) => {
    at(origin);
    expect(webWorkbenchClosed()).toBe(closed);
  });

  it("is open while the shell is prerendered without a page", () => {
    vi.stubGlobal("window", undefined);
    expect(webWorkbenchClosed()).toBe(false);
  });
});

describe("atClosedWorkbench", () => {
  const space = { core: "main", space: "alpha" };
  test.each([
    ["a terminal", { terminalId: "t7" }, {}, false, true],
    ["a Space", {}, space, false, true],
    ["the computer itself, where a browser is approved", {}, {}, false, false],
    ["a Bot", { botId: "b1" }, {}, false, false],
    ["a Bot with the Space left in the address", { botId: "b1" }, space, false, false],
    ["an Explainer or a Workspace over a Space", {}, space, true, false],
    ["an Explainer or a Workspace over a terminal", { terminalId: "t7" }, {}, true, false],
  ])("%s", (_name, params, search, covered, closed) => {
    at("https://sigo.sh");
    expect(atClosedWorkbench(params, search, covered)).toBe(closed);
    at("https://staging.sigo.sh");
    expect(atClosedWorkbench(params, search, covered)).toBe(false);
  });
});

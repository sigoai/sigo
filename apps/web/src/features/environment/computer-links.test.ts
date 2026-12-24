import { defaultParseSearch } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { computerLink, spaceSearchSchema } from "./computer-links.ts";

const parse = (search: string) => spaceSearchSchema.parse(defaultParseSearch(search));

describe("the place in a computer address", () => {
  it("names a Space and one of its tabs", () => {
    expect(parse("?core=main&space=alpha&layoutTab=shell")).toEqual({
      core: "main",
      space: "alpha",
      layoutTab: "shell",
    });
  });

  it("keeps ids that look like numbers or booleans", () => {
    expect(parse("?core=1&space=42&layoutTab=true")).toEqual({
      core: "1",
      space: "42",
      layoutTab: "true",
    });
  });

  it("drops what is not an id", () => {
    const search = `?core=&space=${"x".repeat(257)}&layoutTab=${encodeURIComponent('{"a":1}')}`;
    expect(parse(search)).toEqual({});
    // Read as a number, this id has already lost digits and would name another tab.
    expect(parse("?layoutTab=12345678901234567890")).toEqual({});
  });

  it("does not take the tab of the Workspaces view for its own", () => {
    expect(parse("?core=main&space=alpha&tab=documents")).toEqual({ core: "main", space: "alpha" });
  });
});

describe("computerLink", () => {
  it("links to a tab of a Space", () => {
    expect(
      computerLink("env", { core: "main", space: "alpha", layoutTab: "shell" }).search,
    ).toEqual({ core: "main", space: "alpha", layoutTab: "shell" });
  });

  it("leaves a tab out without its core and Space", () => {
    expect(computerLink("env", { space: "alpha", layoutTab: "shell" }).search).toEqual({
      space: "alpha",
    });
    expect(computerLink("env", { core: "main", layoutTab: "shell" }).search).toEqual({
      core: "main",
    });
    expect(computerLink("env").search).toEqual({});
  });
});

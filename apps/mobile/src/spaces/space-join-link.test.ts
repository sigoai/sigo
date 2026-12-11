import { describe, expect, it } from "vitest";

import { parseSpaceJoinLink } from "./space-join-link.ts";

describe("parseSpaceJoinLink", () => {
  it("parses https universal links for email invitations and Invite links", () => {
    expect(parseSpaceJoinLink("https://sigo.sh/join/abc_123-XYZ")).toEqual({
      token: "abc_123-XYZ",
      source: "invitation",
    });

    expect(
      parseSpaceJoinLink(
        "https://app.sigo.sh/join/lnk_reusableToken99?service=https%3A%2F%2Fapi.sigo.sh",
      ),
    ).toEqual({
      token: "lnk_reusableToken99",
      source: "link",
      service: new URL("https://api.sigo.sh"),
    });
  });

  it("parses custom scheme sigo://join/<token> and local loopback dev links", () => {
    expect(parseSpaceJoinLink("sigo://join/tok_42?service=http%3A%2F%2F127.0.0.1%3A8788")).toEqual({
      token: "tok_42",
      source: "invitation",
      service: new URL("http://127.0.0.1:8788"),
    });

    expect(parseSpaceJoinLink("http://127.0.0.1:8789/join/lnk_local123")).toEqual({
      token: "lnk_local123",
      source: "link",
    });
  });

  it("rejects malformed paths, empty tokens, unsafe schemes, and invalid service origins", () => {
    expect(parseSpaceJoinLink("https://sigo.sh/join/")).toBeNull();
    expect(parseSpaceJoinLink("https://sigo.sh/join/a/b")).toBeNull();
    expect(parseSpaceJoinLink("http://evil.example/join/abc")).toBeNull();
    expect(parseSpaceJoinLink("sigo://join")).toBeNull();
    expect(parseSpaceJoinLink("sigo://inbox")).toBeNull();
    expect(
      parseSpaceJoinLink("https://sigo.sh/join/abc?service=http%3A%2F%2Fevil.example"),
    ).toBeNull();
    expect(parseSpaceJoinLink("not a url")).toBeNull();
  });
});

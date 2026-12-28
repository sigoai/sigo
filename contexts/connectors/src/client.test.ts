import { expect, test } from "vitest";

import { parseOAuthCallbackFragment } from "./client.ts";

const state = "random_part-1.c2lnbzovL29hdXRoL2NhbGxiYWNr";

test("reads a code or an error with the state and the server that answered", () => {
  expect(
    parseOAuthCallbackFragment(`#code=c%2B1&state=${state}&iss=https%3A%2F%2Fmcp.linear.app`),
  ).toEqual({ code: "c+1", state, issuer: "https://mcp.linear.app" });
  expect(parseOAuthCallbackFragment(`state=${state}&error=access_denied`)).toEqual({
    error: "access_denied",
    state,
  });
});

test("a fragment that answers no sign-in is nothing", () => {
  for (const raw of ["", "#", `#state=${state}`, "#code=c", "#code=c&state=short"]) {
    expect(parseOAuthCallbackFragment(raw)).toBeUndefined();
  }
});

import { describe, expect, it } from "vitest";

import { paletteAccountFor, paletteAccountKey } from "./palette-account.ts";

const SERVICE = "https://sigo.example";

describe("palette account", () => {
  it("keys a Desktop account by a hash of its lowercased email, never by the email", () => {
    const mixed = paletteAccountFor(SERVICE, {
      kind: "desktop",
      pending: false,
      email: "Leen@Example.com",
    });
    const lower = paletteAccountFor(SERVICE, {
      kind: "desktop",
      pending: false,
      email: "leen@example.com",
    });
    expect(mixed).toEqual(lower);
    expect(mixed?.accountId).toMatch(/^email:[0-9a-f]{8}$/u);
    const key = paletteAccountKey(mixed!);
    expect(key).not.toContain("leen");
    expect(key).not.toContain("example.com");
    expect(key).not.toContain("%40");
  });

  it("knows no account while sign-in is still loading", () => {
    expect(paletteAccountFor(SERVICE, { kind: "desktop", pending: true, email: undefined })).toBe(
      undefined,
    );
    expect(paletteAccountFor(SERVICE, { kind: "browser", userId: undefined })).toBe(undefined);
  });

  it("uses one signed-out account per Service on Desktop and the browser alike", () => {
    const signedOut = { origin: SERVICE, accountId: "signed-out" };
    expect(paletteAccountFor(SERVICE, { kind: "desktop", pending: false, email: null })).toEqual(
      signedOut,
    );
    expect(
      paletteAccountFor(SERVICE, { kind: "desktop", pending: false, email: undefined }),
    ).toEqual(signedOut);
    expect(paletteAccountFor(SERVICE, { kind: "browser", userId: null })).toEqual(signedOut);
    expect(paletteAccountFor(SERVICE, { kind: "browser", userId: "user-1" })).toEqual({
      origin: SERVICE,
      accountId: "user-1",
    });
  });

  it("uses the local account on a page without a Service", () => {
    expect(paletteAccountFor(undefined, { kind: "browser", userId: undefined })).toEqual({
      origin: "local",
      accountId: "local",
    });
    expect(paletteAccountFor(undefined, { kind: "desktop", pending: false, email: null })).toEqual({
      origin: "local",
      accountId: "signed-out",
    });
  });
});

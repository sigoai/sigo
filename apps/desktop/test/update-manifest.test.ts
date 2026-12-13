import { describe, expect, test } from "vitest";

import {
  compareSemver,
  resolveFeedUrl,
  resolveUpdateOrigin,
  updateManifestSchema,
} from "../src/update-manifest.ts";
import { makeManifest } from "./updates-fixtures.ts";

describe("update-manifest validation and URL safety", () => {
  test("accepts production HTTPS default and explicit loopback HTTP overrides, rejecting insecure non-loopback origins", () => {
    expect(resolveUpdateOrigin(undefined)).toEqual({
      origin: new URL("https://updates.sigo.sh"),
      isOverride: false,
    });
    expect(resolveUpdateOrigin("https://mirror.example.com")).toEqual({
      origin: new URL("https://mirror.example.com"),
      isOverride: true,
    });
    expect(resolveUpdateOrigin("http://127.0.0.1:4321")).toEqual({
      origin: new URL("http://127.0.0.1:4321"),
      isOverride: true,
    });
    expect(resolveUpdateOrigin("http://[::1]:4321")).toEqual({
      origin: new URL("http://[::1]:4321"),
      isOverride: true,
    });

    expect(resolveUpdateOrigin("http://updates.sigo.sh")).toBeUndefined();
    expect(resolveUpdateOrigin("http://localhost:4321")).toBeUndefined();
    expect(resolveUpdateOrigin("https://user:pass@updates.sigo.sh")).toBeUndefined();
    expect(resolveUpdateOrigin("https://updates.sigo.sh/stable")).toBeUndefined();
    expect(resolveUpdateOrigin("https://updates.sigo.sh?x=1")).toBeUndefined();
    expect(resolveUpdateOrigin("javascript:alert(1)")).toBeUndefined();
  });

  test("rejects cross-origin, absolute, traversal, and query-smuggled feedPath values", () => {
    const origin = new URL("https://updates.sigo.sh");
    expect(resolveFeedUrl(origin, "releases/v0.2.0/")?.href).toBe(
      "https://updates.sigo.sh/releases/v0.2.0/",
    );
    expect(resolveFeedUrl(origin, "https://evil.example/releases/v0.2.0/")).toBeUndefined();
    expect(resolveFeedUrl(origin, "//evil.example/releases/v0.2.0/")).toBeUndefined();
    expect(resolveFeedUrl(origin, "/releases/v0.2.0/")).toBeUndefined();
    expect(resolveFeedUrl(origin, "releases/../v0.2.0/")).toBeUndefined();
    expect(resolveFeedUrl(origin, "releases/v0.2.0/?token=1")).toBeUndefined();
    expect(resolveFeedUrl(origin, "releases/v0.2.0/#frag")).toBeUndefined();
  });

  test("validates manifest schema constraints including feedPath match, minimumVersion bound, and release link allowlist", () => {
    expect(updateManifestSchema.safeParse(makeManifest()).success).toBe(true);
    expect(updateManifestSchema.safeParse(makeManifest({ minimumVersion: "0.2.0" })).success).toBe(
      true,
    );

    // Unknown field rejected by strictObject.
    expect(updateManifestSchema.safeParse({ ...makeManifest(), extraField: "nope" }).success).toBe(
      false,
    );
    // feedPath mismatch.
    expect(
      updateManifestSchema.safeParse(makeManifest({ feedPath: "releases/v0.1.9/" })).success,
    ).toBe(false);
    // minimumVersion exceeding version.
    expect(
      updateManifestSchema.safeParse(makeManifest({ version: "0.2.0", minimumVersion: "0.3.0" }))
        .success,
    ).toBe(false);
    // Prerelease or 0.0.0 version rejected.
    expect(updateManifestSchema.safeParse(makeManifest({ version: "0.2.0-beta.1" })).success).toBe(
      false,
    );
    expect(updateManifestSchema.safeParse(makeManifest({ version: "0.0.0" })).success).toBe(false);
    // Non-allowlisted releaseNotesUrl rejected.
    expect(
      updateManifestSchema.safeParse(
        makeManifest({ releaseNotesUrl: "https://evil.example/release" }),
      ).success,
    ).toBe(false);
    // HTTP releaseNotesUrl rejected.
    expect(
      updateManifestSchema.safeParse(
        makeManifest({
          releaseNotesUrl: "http://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
        }),
      ).success,
    ).toBe(false);
  });

  test("compares strict three-part semver numerically", () => {
    expect(compareSemver("0.10.0", "0.2.0")).toBe(1);
    expect(compareSemver("0.2.0", "0.2.0")).toBe(0);
    expect(compareSemver("0.1.9", "0.2.0")).toBe(-1);
    expect(compareSemver("0.2.0", "0.0.0")).toBe(1);
  });
});

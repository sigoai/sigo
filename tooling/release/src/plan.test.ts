import { describe, expect, it } from "vitest";

import { ORIGINS, readActiveVersion, reportsSha, shaSchema, TARGETS } from "./plan.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";

describe("release plan", () => {
  it("deploys Relay, then the API, then the static Web site", () => {
    expect(TARGETS.map((target) => target.name)).toEqual(["relay", "server", "web"]);
  });

  it("probes each target on its own origin", () => {
    expect(TARGETS.map((target) => target.probe(ORIGINS.production))).toEqual([
      "https://relay.sigo.sh/version",
      "https://api.sigo.sh/version",
      "https://sigo.sh/version.json",
    ]);
  });

  it("keeps staging off the production origins", () => {
    const production = Object.values(ORIGINS.production);
    for (const origin of Object.values(ORIGINS.staging)) expect(production).not.toContain(origin);
  });
});

describe("readActiveVersion", () => {
  it("returns the version serving all traffic", () => {
    const json = JSON.stringify({ versions: [{ version_id: "v1", percentage: 100 }] });
    expect(readActiveVersion(json)).toBe("v1");
  });

  it("returns nothing for a split deployment", () => {
    const json = JSON.stringify({
      versions: [
        { version_id: "v1", percentage: 90 },
        { version_id: "v2", percentage: 10 },
      ],
    });
    expect(readActiveVersion(json)).toBeUndefined();
  });

  it("returns nothing when the Worker does not exist yet", () => {
    expect(readActiveVersion("")).toBeUndefined();
    expect(readActiveVersion(JSON.stringify({ error: "not found" }))).toBeUndefined();
  });
});

describe("reportsSha", () => {
  it("matches only the exact released commit", () => {
    expect(reportsSha({ service: "sigo-relay", sha: SHA, release: "1" }, SHA)).toBe(true);
    expect(reportsSha({ sha: "dev" }, SHA)).toBe(false);
    expect(reportsSha("<!doctype html>", SHA)).toBe(false);
  });
});

describe("shaSchema", () => {
  it("rejects short and symbolic refs", () => {
    expect(shaSchema.safeParse(SHA).success).toBe(true);
    expect(shaSchema.safeParse("0123456").success).toBe(false);
    expect(shaSchema.safeParse("main").success).toBe(false);
  });
});

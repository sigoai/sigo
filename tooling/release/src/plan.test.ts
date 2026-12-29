import { describe, expect, it } from "vitest";

import { ORIGINS, reportedSha, shaSchema, TARGETS } from "./plan.ts";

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

describe("reportedSha", () => {
  it("reads the commit of a version body and nothing from anything else", () => {
    expect(reportedSha({ service: "sigo-relay", sha: SHA, release: "1" })).toBe(SHA);
    expect(reportedSha("<!doctype html>")).toBeUndefined();
    expect(reportedSha(undefined)).toBeUndefined();
  });
});

describe("shaSchema", () => {
  it("rejects short and symbolic refs", () => {
    expect(shaSchema.safeParse(SHA).success).toBe(true);
    expect(shaSchema.safeParse("0123456").success).toBe(false);
    expect(shaSchema.safeParse("main").success).toBe(false);
  });
});

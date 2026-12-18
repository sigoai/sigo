import { describe, expect, it } from "vitest";

import { officialService } from "../src/official-service.ts";

describe("officialService", () => {
  it("uses the runtime override for development and tests", () => {
    expect(officialService({ SIGO_SERVICE_ORIGIN: "https://api.staging.sigo.sh" })?.origin).toBe(
      "https://api.staging.sigo.sh",
    );
  });

  it("defaults to the official Service without build or runtime configuration", () => {
    expect(officialService({})?.origin).toBe("https://api.sigo.sh");
  });

  it("rejects an override that is not a bare origin", () => {
    expect(officialService({ SIGO_SERVICE_ORIGIN: "https://api.sigo.sh/path" })).toBeUndefined();
  });
});

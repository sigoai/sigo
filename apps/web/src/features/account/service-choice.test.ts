import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([
  ["https://staging.sigo.sh", "https://api.staging.sigo.sh"],
  ["https://sigo.sh", "https://api.sigo.sh"],
  ["https://staging.sigo.sh.example.com", undefined],
])("resolves the shared Official Service build on %s", async (origin, expected) => {
  vi.stubEnv("VITE_SIGO_OFFICIAL_RELEASE", "1");
  vi.stubGlobal("window", { location: { origin } });

  const { selectedService } = await import("./service-choice.ts");
  expect(selectedService({})?.origin).toBe(expected);
});

it("can prerender the shared build without a browser origin", async () => {
  vi.stubEnv("VITE_SIGO_OFFICIAL_RELEASE", "1");
  vi.stubGlobal("window", undefined);

  const { officialService } = await import("./service-choice.ts");
  expect(officialService).toBeUndefined();
});

it.each(["https://api.local.example", undefined])(
  "preserves explicit or unset local build configuration %s",
  async (origin) => {
    vi.stubEnv("VITE_SIGO_OFFICIAL_RELEASE", undefined);
    vi.stubEnv("VITE_SIGO_OFFICIAL_SERVICE", origin);

    const { selectedService } = await import("./service-choice.ts");
    expect(selectedService({})?.origin).toBe(origin);
  },
);

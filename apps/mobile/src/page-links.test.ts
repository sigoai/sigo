import { expect, it, vi } from "vitest";

import { readServiceSite } from "./account/service-relay.ts";
import { pageUrl } from "./page-links.ts";

const id = "01234567-89ab-4def-8123-456789abcdef";
const page = { kind: "sharedExplainer", address: "edgex", explainerId: id } as const;

it("leaves the official Service out of a link to its site", async () => {
  const service = new URL("https://api.sigo.sh");
  expect(pageUrl(await readServiceSite(service), service, page)).toBe(
    `https://sigo.sh/edgex/explainers/${id}`,
  );
});

it.each(["https://sigo.sh", "https://work.example"])(
  "links to the site %s that a self-hosted Service allows, and names the Service",
  async (web) => {
    const service = new URL("https://sigo.example");
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        Response.json({
          service: "sigo",
          version: 2,
          providers: ["github"],
          jwks: `${service.origin}/api/auth/jwks`,
          relay: "https://relay.example",
          web,
        }),
      ),
    );
    expect(pageUrl(await readServiceSite(service), service, page)).toBe(
      `${web}/edgex/explainers/${id}?service=https%3A%2F%2Fsigo.example`,
    );
    vi.unstubAllGlobals();
  },
);

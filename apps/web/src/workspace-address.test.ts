import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { pageRouteRoots } from "@sigo/commands";
import { workspaceAddressSchema } from "@sigo/workspaces/contract";
import { expect, test } from "vitest";

// TanStack file routes use underscores for pathless layouts and dollar signs for dynamic segments.
test("Every top-level page is reserved for the Service", () => {
  const src = dirname(fileURLToPath(import.meta.url));
  const routes = readdirSync(join(src, "routes"))
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => name.split(".").find((part) => !part.startsWith("_")))
    .filter((part) => part && part !== "index" && part !== "tsx" && !part.startsWith("$"));
  const pages = [...readdirSync(join(src, "../public")), ...readdirSync(join(src, ".."))]
    .filter((name) => name.endsWith(".html"))
    .map((name) => name.slice(0, -5));
  for (const name of [...routes, ...pages, ...pageRouteRoots, "pricing", "docs", "blog"]) {
    expect(workspaceAddressSchema.safeParse(name).success).toBe(false);
  }
});

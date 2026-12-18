import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

const desktopPackageJson = fileURLToPath(new URL("../package.json", import.meta.url));

test("desktop package metadata uses English description", () => {
  const pkg = JSON.parse(readFileSync(desktopPackageJson, "utf8")) as { description?: string };
  expect(pkg.description).toBe("Sigo AI workbench for desktop");
});

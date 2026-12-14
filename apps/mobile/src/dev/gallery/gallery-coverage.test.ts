// Gallery coverage: every component exported by the ui public entrypoint must have a Gallery entry, and entries must not reference nonexistent components.
// Compares source text directly without rendering (rendering requires native modules; Gallery itself is verified in the iOS Simulator via verify-mobile).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "..", "..");

/** Value export names from `export { A, B as C, type T } from "..."`; skips `export type { ... }` statements. */
function exportedValueNames(source: string): string[] {
  const names: string[] = [];
  for (const match of source.matchAll(/export\s+(type\s+)?\{([^}]*)\}/g)) {
    if (match[1] !== undefined) continue;
    for (const raw of (match[2] ?? "").split(",")) {
      const part = raw.trim();
      if (part === "" || part.startsWith("type ")) continue;
      const alias = part.split(/\s+as\s+/).at(-1);
      if (alias !== undefined) names.push(alias);
    }
  }
  return names;
}

/** Components = PascalCase value exports (constants are UPPER_CASE; hooks and functions are camelCase). */
function componentNames(source: string): string[] {
  return exportedValueNames(source).filter((name) => /^[A-Z][a-z]/.test(name));
}

function galleryEntryNames(filter: (file: string) => boolean = () => true): string[] {
  const dir = join(src, "dev", "gallery", "entries");
  return readdirSync(dir)
    .filter((file) => file.endsWith(".tsx") && filter(file))
    .flatMap((file) =>
      [...readFileSync(join(dir, file), "utf8").matchAll(/\bcomponent:\s*"([A-Za-z]+)"/g)].map(
        (match) => match[1] ?? "",
      ),
    );
}

describe("mobile Gallery 覆盖面", () => {
  const exported = componentNames(readFileSync(join(src, "ui", "index.ts"), "utf8"));
  const uiCovered = galleryEntryNames((file) => !file.startsWith("feature-"));
  const allCovered = galleryEntryNames();

  it("能从 ui 入口读出组件名", () => {
    // Known literals: several components guaranteed in the entrypoint to guard against degenerate empty-set parsing false greens.
    expect(exported).toEqual(expect.arrayContaining(["Button", "Sheet", "MessageRow", "Screen"]));
    expect(exported).not.toContain("STATUS_LABEL");
    expect(exported).not.toContain("useSheet");
  });

  it("ui 入口导出的每个组件都有 Gallery 条目", () => {
    expect(exported.filter((name) => !uiCovered.includes(name))).toEqual([]);
  });

  it("Gallery 条目只指向入口导出的组件，且不重复", () => {
    expect(uiCovered.filter((name) => !exported.includes(name))).toEqual([]);
    expect(allCovered.filter((name, index) => allCovered.indexOf(name) !== index)).toEqual([]);
  });
});

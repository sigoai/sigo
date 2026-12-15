import { describe, expect, test } from "vitest";

import * as ui from "../ui/index.ts";
import { GALLERY_ENTRIES } from "./catalog.ts";
import { GALLERY } from "./registry.tsx";

// Gallery coverage (SIGO-136): every component exported from the UI library's public entrypoint (PascalCase function or component object)
// must appear in at least one page's `covers`; adding an export without a Gallery entry fails here.
function exportedComponents() {
  return Object.entries(ui)
    .filter(
      ([name, value]) =>
        /^[A-Z]/.test(name) &&
        !/^[A-Z0-9_]+$/.test(name) &&
        (typeof value === "function" || (typeof value === "object" && value !== null)),
    )
    .map(([name, value]) => ({ name, value }));
}

describe("组件 Gallery", () => {
  test("覆盖组件库公开入口导出的全部组件", () => {
    const covered = new Set<unknown>(Object.values(GALLERY).flatMap((entry) => entry.covers));
    const missing = exportedComponents()
      .filter(({ value }) => !covered.has(value))
      .map(({ name }) => name);
    expect(missing).toEqual([]);
  });

  test("covers 里只放组件库公开导出", () => {
    const exported = new Set<unknown>(exportedComponents().map(({ value }) => value));
    const stray = Object.entries(GALLERY).flatMap(([id, entry]) =>
      entry.covers.filter((value) => !exported.has(value)).map(() => id),
    );
    expect(stray).toEqual([]);
  });

  test("目录 id 唯一", () => {
    const ids = GALLERY_ENTRIES.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

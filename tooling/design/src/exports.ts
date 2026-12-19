/** Whether the source has a named TS export or Rust `pub` item called `name`. */
export function hasExport(source: string, name: string): boolean {
  return [
    new RegExp(
      String.raw`^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+${name}\b`,
      "m",
    ),
    new RegExp(String.raw`^export\s*\{[^}]*\b${name}\b[^}]*\}`, "m"),
    new RegExp(
      String.raw`^pub(?:\([^)]*\))?\s+(?:async\s+)?(?:fn|struct|enum|const|trait|type)\s+${name}\b`,
      "m",
    ),
  ].some((pattern) => pattern.test(source));
}

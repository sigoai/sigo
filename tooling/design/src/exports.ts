/** Whether the source has a named export called `name` (`export function/const/class` or `export { name }`). */
export function hasExport(source: string, name: string): boolean {
  return [
    new RegExp(
      String.raw`^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+${name}\b`,
      "m",
    ),
    new RegExp(String.raw`^export\s*\{[^}]*\b${name}\b[^}]*\}`, "m"),
  ].some((pattern) => pattern.test(source));
}

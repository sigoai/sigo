import { readFileSync } from "node:fs";

// Static hosting config for the official Web site (apps/web/wrangler.jsonc): test fixtures serving apps/web/dist via
// Miniflare read it directly instead of duplicating it, so fallback rule changes propagate automatically.

/** Strip JSONC comments and trailing commas (skipping string contents) to produce standard JSON. */
export function stripJsonc(source: string): string {
  let output = "";
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === '"') {
      const start = index;
      for (index++; index < source.length && source[index] !== '"'; index++)
        if (source[index] === "\\") index++;
      output += source.slice(start, index + 1);
    } else if (char === "/" && source[index + 1] === "/") {
      while (index < source.length && source[index] !== "\n") index++;
      output += "\n";
    } else if (char === "/" && source[index + 1] === "*") {
      index = source.indexOf("*/", index + 2);
      if (index < 0) throw new Error("JSONC 块注释没有结束。");
      index++;
    } else output += char;
  }
  return output.replace(/,(\s*[}\]])/g, "$1");
}

/** Value of `assets.not_found_handling` in wrangler.jsonc, passed verbatim to Miniflare's `assetConfig`. */
export function webAssetConfig(): {
  not_found_handling: "single-page-application" | "404-page" | "none";
} {
  const path = new URL("../../apps/web/wrangler.jsonc", import.meta.url);
  const config: unknown = JSON.parse(stripJsonc(readFileSync(path, "utf8")));
  const assets =
    typeof config === "object" && config !== null && "assets" in config ? config.assets : undefined;
  const handling =
    typeof assets === "object" && assets !== null && "not_found_handling" in assets
      ? assets.not_found_handling
      : undefined;
  if (handling !== "single-page-application" && handling !== "404-page" && handling !== "none")
    throw new Error(
      `apps/web/wrangler.jsonc 的 assets.not_found_handling 不合法：${String(handling)}`,
    );
  return { not_found_handling: handling };
}

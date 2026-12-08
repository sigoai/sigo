// Pure path validation and sensitive-file classification for root-relative POSIX paths (ADR-0038).

export const MAX_RELATIVE_PATH_LENGTH: number = 4096;

export type RelativePathValidation =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Validate a root-relative POSIX path (`""` for root directory).
 * Rejects absolute paths, Windows drive prefixes, backslashes, `.` / `..` segments,
 * NUL / ASCII control characters, trailing slashes, empty segments, and overly long paths.
 */
export function validateRelativePath(value: string): RelativePathValidation {
  if (value.length > MAX_RELATIVE_PATH_LENGTH) {
    return { ok: false, reason: "Path exceeds maximum length." };
  }
  if (value === "") {
    return { ok: true, path: "" };
  }
  if (value.startsWith("/") || value.startsWith("\\")) {
    return { ok: false, reason: "Absolute paths are not allowed." };
  }
  if (/^[a-zA-Z]:/.test(value)) {
    return { ok: false, reason: "Drive-qualified paths are not allowed." };
  }
  if (value.includes("\\")) {
    return { ok: false, reason: "Backslashes are not allowed in root-relative paths." };
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return { ok: false, reason: "Control characters are not allowed in paths." };
    }
  }
  if (value.endsWith("/")) {
    return { ok: false, reason: "Trailing slashes are not allowed." };
  }
  const segments = value.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      return { ok: false, reason: "Empty or dot path segments are not allowed." };
    }
  }
  return { ok: true, path: value };
}

/**
 * Sensitive files per ADR-0038: listed normally in directory trees, but never prefetched or cached.
 * Matches `.env*`, `*.pem`, `*.key`, `id_*`, `*.p12`, `.npmrc`, and `.netrc` on the file basename.
 */
export function isSensitiveFilePath(relativePath: string): boolean {
  const slash = relativePath.lastIndexOf("/");
  const base = slash >= 0 ? relativePath.slice(slash + 1) : relativePath;
  if (!base) return false;
  if (base === ".npmrc" || base === ".netrc") return true;
  if (base.startsWith(".env")) return true;
  if (base.startsWith("id_")) return true;
  if (base.endsWith(".pem") || base.endsWith(".key") || base.endsWith(".p12")) return true;
  return false;
}

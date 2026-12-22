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

const SENSITIVE_SUFFIXES = [".pem", ".key", ".p12"] as const;

/** Lowercases only ASCII letters, matching Rust `eq_ignore_ascii_case` (no Unicode case folding). */
function toAsciiLowerCase(value: string): string {
  return value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

/**
 * Sensitive files per ADR-0038: listed normally in directory trees, but never prefetched or cached.
 * Matches `.env*`, `id_*`, `.npmrc`, and `.netrc` on the file basename, plus any basename that ends
 * with `.pem`, `.key`, or `.p12` compared ASCII case-insensitively (so a bare `.pem` and `X.PEM`
 * match too). The Rust `sigo_files::is_sensitive_file_path` applies the same rule.
 */
export function isSensitiveFilePath(relativePath: string): boolean {
  const slash = relativePath.lastIndexOf("/");
  const base = slash >= 0 ? relativePath.slice(slash + 1) : relativePath;
  if (!base) return false;
  if (base === ".npmrc" || base === ".netrc") return true;
  if (base.startsWith(".env")) return true;
  if (base.startsWith("id_")) return true;
  const lowered = toAsciiLowerCase(base);
  return SENSITIVE_SUFFIXES.some((suffix) => lowered.endsWith(suffix));
}

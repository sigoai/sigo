import type { LanguageInput } from "@shikijs/core/types";

/** Canonical Shiki grammar IDs supported for lazy per-language loading. */
export const SUPPORTED_CODE_LANGUAGES = [
  "typescript",
  "tsx",
  "javascript",
  "jsx",
  "json",
  "jsonc",
  "markdown",
  "css",
  "scss",
  "html",
  "xml",
  "yaml",
  "toml",
  "rust",
  "python",
  "go",
  "shellscript",
  "sql",
  "c",
  "cpp",
  "swift",
  "kotlin",
  "java",
  "ruby",
  "php",
  "dockerfile",
  "graphql",
  "diff",
  "ini",
  "makefile",
  "zig",
  "lua",
] as const;

export type SupportedCodeLanguage = (typeof SUPPORTED_CODE_LANGUAGES)[number];

const ALIAS_TO_LANGUAGE: Readonly<Record<string, SupportedCodeLanguage>> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  typescript: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  javascript: "javascript",
  jsx: "jsx",
  json: "json",
  jsonc: "jsonc",
  md: "markdown",
  markdown: "markdown",
  mdown: "markdown",
  mkd: "markdown",
  mdx: "markdown",
  css: "css",
  scss: "scss",
  html: "html",
  htm: "html",
  xml: "xml",
  svg: "xml",
  plist: "xml",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  rs: "rust",
  rust: "rust",
  py: "python",
  python: "python",
  go: "go",
  golang: "go",
  sh: "shellscript",
  bash: "shellscript",
  zsh: "shellscript",
  shell: "shellscript",
  shellscript: "shellscript",
  console: "shellscript",
  sql: "sql",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  "c++": "cpp",
  swift: "swift",
  kt: "kotlin",
  kts: "kotlin",
  kotlin: "kotlin",
  java: "java",
  rb: "ruby",
  ruby: "ruby",
  php: "php",
  dockerfile: "dockerfile",
  docker: "dockerfile",
  graphql: "graphql",
  gql: "graphql",
  diff: "diff",
  patch: "diff",
  ini: "ini",
  env: "ini",
  dotenv: "ini",
  conf: "ini",
  makefile: "makefile",
  mk: "makefile",
  zig: "zig",
  lua: "lua",
};

const SPECIAL_FILENAME_TO_LANGUAGE: Readonly<Record<string, SupportedCodeLanguage>> = {
  dockerfile: "dockerfile",
  makefile: "makefile",
  gnumakefile: "makefile",
  "cmakelists.txt": "makefile",
  ".bashrc": "shellscript",
  ".zshrc": "shellscript",
  ".profile": "shellscript",
  ".gitignore": "ini",
  ".editorconfig": "ini",
  ".npmrc": "ini",
};

/** Resolve a file path, filename, or Markdown fenced code info string to a supported Shiki grammar ID. */
export function resolveCodeLanguage(pathOrLang: string): SupportedCodeLanguage | null {
  const trimmed = pathOrLang.trim();
  if (trimmed.length === 0) return null;

  // Handle fenced code block info strings (e.g., "ts title=foo" -> "ts").
  const firstToken = trimmed.split(/\s+/)[0] ?? "";
  const lowerToken = firstToken.toLowerCase();

  // Direct alias match (for fenced code blocks such as "ts", "bash", "json").
  if (!lowerToken.includes("/") && !lowerToken.includes(".")) {
    const direct = ALIAS_TO_LANGUAGE[lowerToken];
    if (direct) return direct;
  }

  const slash = lowerToken.lastIndexOf("/");
  const base = slash >= 0 ? lowerToken.slice(slash + 1) : lowerToken;

  const special = SPECIAL_FILENAME_TO_LANGUAGE[base];
  if (special) return special;

  if (base.startsWith(".env")) return "ini";

  const dot = base.lastIndexOf(".");
  if (dot > 0 && dot < base.length - 1) {
    const ext = base.slice(dot + 1);
    return ALIAS_TO_LANGUAGE[ext] ?? null;
  }

  return ALIAS_TO_LANGUAGE[base] ?? null;
}

const LANGUAGE_IMPORTERS: Readonly<Record<SupportedCodeLanguage, () => Promise<LanguageInput>>> = {
  typescript: () => import("@shikijs/langs/typescript"),
  tsx: () => import("@shikijs/langs/tsx"),
  javascript: () => import("@shikijs/langs/javascript"),
  jsx: () => import("@shikijs/langs/jsx"),
  json: () => import("@shikijs/langs/json"),
  jsonc: () => import("@shikijs/langs/jsonc"),
  markdown: () => import("@shikijs/langs/markdown"),
  css: () => import("@shikijs/langs/css"),
  scss: () => import("@shikijs/langs/scss"),
  html: () => import("@shikijs/langs/html"),
  xml: () => import("@shikijs/langs/xml"),
  yaml: () => import("@shikijs/langs/yaml"),
  toml: () => import("@shikijs/langs/toml"),
  rust: () => import("@shikijs/langs/rust"),
  python: () => import("@shikijs/langs/python"),
  go: () => import("@shikijs/langs/go"),
  shellscript: () => import("@shikijs/langs/shellscript"),
  sql: () => import("@shikijs/langs/sql"),
  c: () => import("@shikijs/langs/c"),
  cpp: () => import("@shikijs/langs/cpp"),
  swift: () => import("@shikijs/langs/swift"),
  kotlin: () => import("@shikijs/langs/kotlin"),
  java: () => import("@shikijs/langs/java"),
  ruby: () => import("@shikijs/langs/ruby"),
  php: () => import("@shikijs/langs/php"),
  dockerfile: () => import("@shikijs/langs/dockerfile"),
  graphql: () => import("@shikijs/langs/graphql"),
  diff: () => import("@shikijs/langs/diff"),
  ini: () => import("@shikijs/langs/ini"),
  makefile: () => import("@shikijs/langs/makefile"),
  zig: () => import("@shikijs/langs/zig"),
  lua: () => import("@shikijs/langs/lua"),
};

/** Lazily import a single Shiki TextMate grammar on demand. */
export function loadShikiLanguage(lang: SupportedCodeLanguage): Promise<LanguageInput> {
  return LANGUAGE_IMPORTERS[lang]();
}

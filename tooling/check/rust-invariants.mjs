// Source-text rules for the native Rust crates, run by `pnpm rust:check` right after
// `cargo xtask invariants`, which owns the dependency graph and manifest rules (ADR-0096 section 4).
// The remaining rules move to the xtask and this script is deleted (removed by SIGO-1182).
// Usage: node tooling/check/rust-invariants.mjs [workspace root]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { checkDomainCodesSync } from "./domain-codes.mjs";

const MACHINE_CRATE_NAME = /^sigo-.+-machine$/;
const DESKTOP_CLIENT_CRATE_NAME = /^sigo-(?!service-).+-client$/;
const COMMENT_OR_LITERAL =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|r(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[^\n]|[^'\\\n])'/g;

/** Blanks comments, and literals too unless `keepLiterals`; line numbers stay the same. */
function code(source, { keepLiterals = false } = {}) {
  return source.replace(COMMENT_OR_LITERAL, (match) => {
    if (keepLiterals && !/^\/[/*]/.test(match)) return match;
    return match.replace(/[^\n]/g, " ");
  });
}

const squash = (text) => text.replace(/\s+/g, "");

const fileCache = new Map();

function rustFiles(directory) {
  if (fileCache.has(directory)) return fileCache.get(directory);
  const files = existsSync(directory)
    ? readdirSync(directory, { recursive: true })
        .filter((file) => file.endsWith(".rs"))
        .map((file) => join(directory, file))
    : [];
  fileCache.set(directory, files);
  return files;
}

/** Splits a top-level comma list while ignoring nested brackets and quoted strings. */
function splitTopLevel(text) {
  const parts = [];
  let current = "";
  let quote = "";
  let escaped = false;
  let depth = 0;
  for (const char of text) {
    if (quote === '"') {
      current += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quote = "";
      continue;
    }
    if (quote === "'") {
      current += char;
      if (char === "'") quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === "[" || char === "{" || char === "(") {
      depth++;
      current += char;
    } else if (char === "]" || char === "}" || char === ")") {
      depth = Math.max(0, depth - 1);
      current += char;
    } else if (char === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim() !== "") parts.push(current);
  return parts;
}

const IDENTIFIER = /[A-Za-z0-9_]/;
const STRING_ERROR_TYPE = /^(?:::)?(?:std::string::|alloc::string::)?String$/;
const CFG_ATTR = /#\s*(!?)\s*\[\s*cfg\s*\(/g;

/** True when a `cfg(...)` predicate holds only under `cfg(test)`. */
function isTestCfg(predicate) {
  const trimmed = predicate.trim();
  if (trimmed === "test") return true;
  const match = /^all\s*\(([\s\S]*)\)$/.exec(trimmed);
  if (!match) return false;
  return splitTopLevel(match[1]).some(isTestCfg);
}

/** Returns the index just after the matching closing delimiter, or -1 if unmatched. */
function matchingClose(text, openIndex, openChar, closeChar) {
  let depth = 1;
  for (let index = openIndex + 1; index < text.length; index++) {
    const char = text[index];
    if (char === openChar) depth++;
    else if (char === closeChar) {
      depth--;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

/** Skips one item following an attribute, including a braced body. */
function endOfItem(text, start) {
  let index = start;
  while (index < text.length) {
    while (index < text.length && /\s/.test(text[index])) index++;
    if (text[index] === "#" && text[index + 1] === "[") {
      const close = matchingClose(text, index + 1, "[", "]");
      if (close === -1) return text.length;
      index = close;
      continue;
    }
    break;
  }
  let parens = 0;
  let brackets = 0;
  for (; index < text.length; index++) {
    const char = text[index];
    if (char === "(") parens++;
    else if (char === ")") parens--;
    else if (char === "[") brackets++;
    else if (char === "]") brackets--;
    else if (parens === 0 && brackets === 0) {
      if (char === ";") return index + 1;
      if (char === "{") {
        const close = matchingClose(text, index, "{", "}");
        return close === -1 ? text.length : close;
      }
    }
  }
  return text.length;
}

/** Production view: comments and literals blanked, and `#[cfg(test)]` items removed; lines kept. */
function productionView(source, stripped = code(source)) {
  let text = stripped;
  let index = 0;
  while (index < text.length) {
    CFG_ATTR.lastIndex = index;
    const match = CFG_ATTR.exec(text);
    if (!match) break;
    const parenOpen = match.index + match[0].length - 1;
    const parenClose = matchingClose(text, parenOpen, "(", ")");
    if (parenClose === -1) break;
    const bracketOpen = text.indexOf("[", match.index);
    const bracketClose = matchingClose(text, bracketOpen, "[", "]");
    if (bracketClose === -1) break;
    const predicate = text.slice(parenOpen + 1, parenClose - 1);
    const trailing = text.slice(parenClose, bracketClose - 1).trim();
    if (trailing !== "" || !isTestCfg(predicate)) {
      index = bracketClose;
      continue;
    }
    if (match[1] === "!") return "";
    const end = endOfItem(text, bracketClose);
    text =
      text.slice(0, match.index) +
      text.slice(match.index, end).replace(/[^\n]/g, " ") +
      text.slice(end);
    index = end;
  }
  return text;
}

const testOnlyFileCache = new Map();

/** Source files under `crate/src` loaded exclusively through `#[cfg(test)] mod <name>;`. */
function testOnlyFiles(crate, read) {
  if (testOnlyFileCache.has(crate)) return testOnlyFileCache.get(crate);
  const srcFiles = rustFiles(join(crate, "src"));
  const excluded = new Set();
  for (const file of srcFiles) {
    const source = read(file);
    if (
      !source.includes("test") ||
      !source.includes("cfg") ||
      !/\bmod\s+[A-Za-z_][A-Za-z0-9_]*\s*;/.test(source)
    ) {
      continue;
    }
    const stripped = code(source);
    let prod = null;
    const base = basename(file);
    const dir =
      base === "lib.rs" || base === "main.rs" || base === "mod.rs"
        ? dirname(file)
        : join(dirname(file), base.slice(0, -3));
    let index = 0;
    while (index < stripped.length) {
      CFG_ATTR.lastIndex = index;
      const match = CFG_ATTR.exec(stripped);
      if (!match) break;
      const parenOpen = match.index + match[0].length - 1;
      const parenClose = matchingClose(stripped, parenOpen, "(", ")");
      if (parenClose === -1) break;
      const bracketOpen = stripped.indexOf("[", match.index);
      const bracketClose = matchingClose(stripped, bracketOpen, "[", "]");
      if (bracketClose === -1) break;
      const predicate = stripped.slice(parenOpen + 1, parenClose - 1);
      if (match[1] === "!" || !isTestCfg(predicate)) {
        index = bracketClose;
        continue;
      }
      const end = endOfItem(stripped, bracketClose);
      const item = stripped.slice(bracketClose, end);
      const modMatch = /\bmod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/.exec(item);
      if (modMatch) {
        prod ??= productionView(source, stripped);
        const modName = modMatch[1];
        const prodMod = new RegExp(`\\bmod\\s+${modName}\\s*;`);
        if (!prodMod.test(prod)) {
          const singleFile = join(dir, `${modName}.rs`);
          const subdirPrefix = `${join(dir, modName)}${sep}`;
          for (const candidate of srcFiles) {
            if (candidate === singleFile || candidate.startsWith(subdirPrefix)) {
              excluded.add(candidate);
            }
          }
        }
      }
      index = end;
    }
  }
  testOnlyFileCache.set(crate, excluded);
  return excluded;
}

/** Parses the top-level generic arguments of `Result<...>` starting after `<`. */
function parseAngleArguments(text, start) {
  const args = [];
  let current = "";
  let depth = 1;
  let parens = 0;
  let brackets = 0;
  let braces = 0;
  for (let index = start; index < text.length && index - start < 2000;) {
    const char = text[index];
    if (char === "/" && text[index + 1] === "/") {
      while (index < text.length && text[index] !== "\n") index++;
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      index += 2;
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index++;
      index += 2;
      continue;
    }
    if (char === "-" && text[index + 1] === ">") {
      current += "->";
      index += 2;
      continue;
    }
    if (char === "<") {
      depth++;
      current += char;
      index++;
      continue;
    }
    if (char === ">") {
      depth--;
      if (depth === 0) {
        args.push(current);
        return args;
      }
      current += char;
      index++;
      continue;
    }
    if (char === "(") parens++;
    else if (char === ")") parens--;
    else if (char === "[") brackets++;
    else if (char === "]") brackets--;
    else if (char === "{") braces++;
    else if (char === "}") braces--;
    if (char === "," && depth === 1 && parens === 0 && brackets === 0 && braces === 0) {
      args.push(current);
      current = "";
      index++;
      continue;
    }
    current += char;
    index++;
  }
  return null;
}

function skipSpaceAndComments(text, start) {
  let cursor = start;
  for (;;) {
    while (cursor < text.length && /\s/.test(text[cursor])) cursor++;
    if (text[cursor] === "/" && text[cursor + 1] === "/") {
      while (cursor < text.length && text[cursor] !== "\n") cursor++;
      continue;
    }
    if (text[cursor] === "/" && text[cursor + 1] === "*") {
      cursor += 2;
      while (cursor < text.length && !(text[cursor] === "*" && text[cursor + 1] === "/")) {
        cursor++;
      }
      cursor += 2;
      continue;
    }
    return cursor;
  }
}

function findStringResultStarts(text) {
  const starts = [];
  let index = 0;
  while (index < text.length) {
    const at = text.indexOf("Result", index);
    if (at === -1) break;
    const before = at === 0 ? "" : text[at - 1];
    const after = text[at + 6] ?? "";
    if (IDENTIFIER.test(before) || IDENTIFIER.test(after)) {
      index = at + 6;
      continue;
    }
    let cursor = skipSpaceAndComments(text, at + 6);
    if (text[cursor] === ":" && text[cursor + 1] === ":") {
      cursor = skipSpaceAndComments(text, cursor + 2);
    }
    if (text[cursor] !== "<") {
      index = at + 6;
      continue;
    }
    const args = parseAngleArguments(text, cursor + 1);
    if (args && args.length >= 2 && STRING_ERROR_TYPE.test(squash(args[1]))) {
      starts.push(at);
    }
    index = at + 6;
  }
  return starts;
}

/** Production code returns typed errors instead of `Result<..., String>` (ADR-0080). */
function checkStringResults({ crates, path, read }) {
  const violations = [];
  for (const crate of crates) {
    for (const file of rustFiles(join(crate, "src"))) {
      const source = read(file);
      if (
        !source.includes("Result") ||
        !source.includes("String") ||
        findStringResultStarts(source).length === 0
      ) {
        continue;
      }
      const text = productionView(source);
      const starts = findStringResultStarts(text);
      if (starts.length === 0 || testOnlyFiles(crate, read).has(file)) continue;
      for (const start of starts) {
        const line = text.slice(0, start).split("\n").length;
        violations.push(
          `${path(file)}:${line}: production code must not return Result<..., String>`,
        );
      }
    }
  }
  return violations;
}

const INNER_ATTR = /#\s*!\s*\[/g;

/**
 * Production code has no crate-level or module-level `#![allow(...)]` or `#![expect(...)]`
 * exemptions for panic lints (ADR-0080) or `indexing_slicing` (ADR-0096 section 5).
 */
function checkCrateLintAllows({ crates, path, read }) {
  const violations = [];
  for (const crate of crates) {
    for (const file of rustFiles(join(crate, "src"))) {
      const source = read(file);
      if (
        !source.includes("#!") ||
        (!source.includes("allow") && !source.includes("expect")) ||
        (!source.includes("unwrap_used") &&
          !source.includes("expect_used") &&
          !source.includes("panic") &&
          !source.includes("indexing_slicing"))
      ) {
        continue;
      }
      const text = productionView(source);
      const fileViolations = [];
      let index = 0;
      while (index < text.length) {
        INNER_ATTR.lastIndex = index;
        const match = INNER_ATTR.exec(text);
        if (!match) break;
        const bracketOpen = match.index + match[0].length - 1;
        const bracketClose = matchingClose(text, bracketOpen, "[", "]");
        if (bracketClose === -1) break;
        const attribute = text.slice(bracketOpen + 1, bracketClose - 1);
        for (const directive of attribute.matchAll(/\b(allow|expect)\s*\(([^()]*)\)/g)) {
          const banned = new Set();
          for (const lint of directive[2].split(",")) {
            const name = squash(lint);
            if (/^(?:clippy::)?(?:unwrap_used|expect_used|panic|indexing_slicing)$/.test(name)) {
              banned.add(name);
            }
          }
          if (banned.size > 0) {
            const line = text.slice(0, match.index).split("\n").length;
            const lints = [...banned].toSorted((a, b) => a.localeCompare(b)).join(", ");
            fileViolations.push(
              `${path(file)}:${line}: production code must not declare #![${directive[1]}(...)] for ${lints}`,
            );
          }
        }
        index = bracketClose;
      }
      if (fileViolations.length > 0 && !testOnlyFiles(crate, read).has(file)) {
        violations.push(...fileViolations);
      }
    }
  }
  return violations;
}

/**
 * Machine crate production source uses no std I/O, threads or clocks (ADR-0087 section 10).
 * Their dependencies are checked by `cargo xtask invariants`.
 */
function checkMachineCratesSansIo({ crates, path, read }) {
  const violations = [];
  const forbiddenIoPatterns = [
    {
      pattern: /(?<![A-Za-z0-9_])(?:::\s*)?std\s*::\s*(fs|net|thread|process)\b/g,
      describe: (match) => `std::${match[1]}`,
    },
    {
      pattern:
        /(?<![A-Za-z0-9_])(?:(?:::\s*)?std\s*::\s*time\s*::\s*)?(Instant|SystemTime)\s*::\s*now\b/g,
      describe: (match) => `${match[1]}::now`,
    },
  ];
  for (const crate of crates) {
    const name = basename(crate);
    if (!MACHINE_CRATE_NAME.test(name)) continue;
    for (const file of rustFiles(join(crate, "src"))) {
      if (testOnlyFiles(crate, read).has(file)) continue;
      const prod = productionView(read(file));
      for (const { pattern, describe } of forbiddenIoPatterns) {
        pattern.lastIndex = 0;
        let match;
        while ((match = pattern.exec(prod)) !== null) {
          const line = prod.slice(0, match.index).split("\n").length;
          violations.push(
            `${path(file)}:${line}: machine crate '${name}' must stay sans-IO and cannot use ${describe(match)} in production code (ADR-0087 section 10)`,
          );
        }
      }
    }
  }
  return violations;
}

/** Extracts identifier names imported from `sigo_protocol` in a Rust source file. */
function importedProtocolIdentifiers(prodText) {
  const names = new Set();
  const usePattern = /\buse\s+(?:::\s*)?sigo_protocol\s*::([^;]+);/g;
  let match;
  while ((match = usePattern.exec(prodText)) !== null) {
    const clause = match[1];
    // Split leaf segments after braces or final `::`.
    const braceMatch = /\{([\s\S]*)\}/.exec(clause);
    const items = braceMatch ? splitTopLevel(braceMatch[1]) : [clause];
    for (const raw of items) {
      const cleaned = raw.trim();
      if (!cleaned || cleaned === "*" || cleaned === "self") continue;
      const alias = /\bas\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(cleaned);
      if (alias) {
        names.add(alias[1]);
        continue;
      }
      const tail = cleaned.split("::").pop()?.trim();
      if (tail && /^[A-Za-z_][A-Za-z0-9_]*$/.test(tail) && tail !== "self") {
        names.add(tail);
      }
    }
  }
  return names;
}

/** Finds public API items that leak `sigo_protocol` types (ADR-0087 sections 9 & 10). */
function checkNoProtocolLeakage({ crates, path, read }) {
  const violations = [];
  for (const crate of crates) {
    const relCrate = path(crate);
    const name = basename(crate);
    // The `sigo-native -> sigo-protocol` dependency is a forbidden edge in `cargo xtask invariants`.
    if (relCrate === "apps/desktop/ext/sigo-native") {
      for (const file of rustFiles(join(crate, "src"))) {
        if (testOnlyFiles(crate, read).has(file)) continue;
        const prod = productionView(read(file));
        const match = /\bsigo_protocol\b/.exec(prod);
        if (match) {
          const line = prod.slice(0, match.index).split("\n").length;
          violations.push(
            `${path(file)}:${line}: generated protocol types (sigo_protocol) must never appear in sigo-native bindings (ADR-0087 section 10)`,
          );
        }
      }
      continue;
    }

    if (!DESKTOP_CLIENT_CRATE_NAME.test(name)) continue;
    for (const file of rustFiles(join(crate, "src"))) {
      const source = read(file);
      if (!source.includes("sigo_protocol")) continue;
      if (testOnlyFiles(crate, read).has(file)) continue;
      const prod = productionView(source);
      const imported = importedProtocolIdentifiers(prod);
      const leakedTokens = ["sigo_protocol", ...imported];
      const leakPattern = new RegExp(`\\b(?:${leakedTokens.join("|")})\\b`);

      // Block `pub use ... sigo_protocol ...` and `pub use ... <ImportedProtoType> ...`.
      const pubUsePattern = /\bpub\s+use\s+([^;]+);/g;
      let match;
      while ((match = pubUsePattern.exec(prod)) !== null) {
        if (leakPattern.test(match[1])) {
          const line = prod.slice(0, match.index).split("\n").length;
          violations.push(
            `${path(file)}:${line}: client crate '${name}' must not re-export generated sigo_protocol types in its public API (ADR-0087 section 10)`,
          );
        }
      }

      // Block true `pub` items (excluding `pub(crate)` / `pub(super)` / `pub(in ...)`) referencing sigo_protocol.
      const pubItemPattern =
        /\bpub\s+(?:(?:const|async|unsafe)\s+)*(fn|struct|enum|trait|type|const|static)\b/g;
      while ((match = pubItemPattern.exec(prod)) !== null) {
        const kind = match[1];
        let end = endOfItem(prod, match.index);
        if (kind === "fn") {
          // For `pub fn`, inspect only the signature up to `{` or `;` so private function bodies can convert proto types.
          let parens = 0;
          let brackets = 0;
          let angles = 0;
          for (let cursor = match.index; cursor < end; cursor++) {
            const ch = prod[cursor];
            if (ch === "(") parens++;
            else if (ch === ")") parens--;
            else if (ch === "[") brackets++;
            else if (ch === "]") brackets--;
            else if (ch === "<") angles++;
            else if (ch === ">" && prod[cursor - 1] !== "-") angles = Math.max(0, angles - 1);
            else if (parens === 0 && brackets === 0 && angles === 0 && (ch === "{" || ch === ";")) {
              end = cursor;
              break;
            }
          }
        }
        const slice = prod.slice(match.index, end);
        if (leakPattern.test(slice)) {
          const line = prod.slice(0, match.index).split("\n").length;
          violations.push(
            `${path(file)}:${line}: client crate '${name}' public ${kind} must not expose generated sigo_protocol types (ADR-0087 section 10)`,
          );
        }
      }
    }
  }
  return violations;
}

/** Layer 3 of `CRATE_LAYERS` in tooling/xtask/src/rules/layers.rs (removed by SIGO-1182). */
const LAYER_3_CRATES = new Set([
  "sigo-access",
  "sigo-workspace-replica",
  "sigo-terminal-streams",
  "sigo-workbench",
  "sigo-files",
  "sigo-conversations",
  "sigo-inbox",
  "sigo-notifications",
  "sigo-peer-environment",
  "sigo-model-access",
  "sigo-connectors",
  "sigo-routines",
  "sigo-skills",
  "sigo-bots",
  "sigo-account-client",
  "sigo-environment-client",
  "sigo-terminal-client",
  "sigo-layout-client",
  "sigo-conversation-client",
  "sigo-shell-client",
]);

/** Layer 3 domain crate roots expose only a minimal facade, never internal store/rpc modules. */
function checkFacadeEncapsulation({ crates, path, read }) {
  const violations = [];
  for (const crate of crates) {
    const name = basename(crate);
    if (!LAYER_3_CRATES.has(name)) continue;
    const lib = join(crate, "src", "lib.rs");
    if (!existsSync(lib)) continue;
    const text = productionView(code(read(lib)));
    const pattern = /\bpub\s+mod\s+(store|rpc)\b/g;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const line = text.slice(0, match.index).split("\n").length;
      violations.push(
        `${path(lib)}:${line}: Layer 3 crate lib.rs must not export 'pub mod ${match[1]}' (re-export a minimal facade instead; ADR-0082)`,
      );
    }
  }
  return violations;
}

const RULES = [
  checkMachineCratesSansIo,
  checkNoProtocolLeakage,
  checkStringResults,
  checkCrateLintAllows,
  checkDomainCodesSync,
  checkFacadeEncapsulation,
];

function discoverWorkspaceCrates(root) {
  const roots = [join(root, "crates"), join(root, "apps", "desktop", "ext")];
  const crates = [];
  for (const directory of roots) {
    if (!existsSync(directory)) continue;
    for (const name of readdirSync(directory)) {
      const crate = join(directory, name);
      if (existsSync(join(crate, "Cargo.toml"))) crates.push(crate);
    }
  }
  return crates;
}

function runCli() {
  const root = resolve(process.argv[2] ?? fileURLToPath(new URL("../..", import.meta.url)));
  const crates = discoverWorkspaceCrates(root);
  if (crates.length === 0) throw new Error(`No crates found in ${join(root, "crates")}`);

  const cache = new Map();
  const workspace = {
    root,
    crates,
    path: (file) => relative(root, file).split(sep).join("/"),
    read: (file) => {
      let source = cache.get(file);
      if (source === undefined) {
        source = readFileSync(file, "utf8");
        cache.set(file, source);
      }
      return source;
    },
  };
  const violations = RULES.flatMap((rule) => rule(workspace));
  if (violations.length > 0) {
    console.error(
      `Rust source rules failed (ADR-0079, ADR-0080, ADR-0082):\n${violations.join("\n")}`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}

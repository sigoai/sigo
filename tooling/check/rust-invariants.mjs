// Static source rules for the native Rust crates, run first by `pnpm rust:check` (ADR-0079, ADR-0080).
// Usage: node tooling/check/rust-invariants.mjs [workspace root]
// It reads source text only, so it must stay under 50 ms. Add a rule by appending to RULES.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { checkDomainCodesSync } from "./domain-codes.mjs";

const FORBID_UNSAFE = "#![forbid(unsafe_code)]";
/** Crate roots that may contain `unsafe`, with the attributes each must carry instead (ADR-0079). */
const UNSAFE_ROOTS = {
  "crates/sigo-platform/src/lib.rs": [
    "#![deny(clippy::undocumented_unsafe_blocks)]",
    "#![deny(unsafe_op_in_unsafe_fn)]",
  ],
  // Only the Linux musl mimalloc setup.
  "crates/sigo/src/main.rs": [
    '#![cfg_attr(not(all(target_os = "linux", target_env = "musl")), forbid(unsafe_code))]',
  ],
};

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

/** Library and binary roots of a crate, including `src/bin`. */
function productionRoots(crate) {
  const bin = join(crate, "src", "bin");
  const binaries = existsSync(bin)
    ? readdirSync(bin).map((name) => (name.endsWith(".rs") ? name : join(name, "main.rs")))
    : [];
  return [
    join(crate, "src", "lib.rs"),
    join(crate, "src", "main.rs"),
    ...binaries.map((name) => join(bin, name)),
  ].filter((file) => existsSync(file));
}

/** Every production crate root keeps `unsafe` out, apart from UNSAFE_ROOTS. */
function checkCrateRoots({ crates, path, read }) {
  return crates.flatMap(productionRoots).flatMap((file) => {
    const source = squash(code(read(file), { keepLiterals: true }));
    const required = UNSAFE_ROOTS[path(file)] ?? [FORBID_UNSAFE];
    return required
      .filter((attribute) => !source.includes(squash(attribute)))
      .map((attribute) => `${path(file)}:1: crate root must declare ${attribute}`);
  });
}

/** Tests, examples, benches, and build scripts are separate crates that no library root covers. */
function checkAuxiliaryTargets({ crates, path, read }) {
  return crates
    .flatMap((crate) => {
      if (path(crate) === "crates/sigo-platform") return [];
      const directories = ["tests", "examples", "benches"].map((name) => join(crate, name));
      const buildScript = join(crate, "build.rs");
      return directories.flatMap(rustFiles).concat(existsSync(buildScript) ? [buildScript] : []);
    })
    .flatMap((file) => {
      const source = read(file);
      // Most files never mention it, so they skip the slower literal pass.
      const index = source.includes("unsafe") ? code(source).search(/\bunsafe\b/) : -1;
      if (index === -1) return [];
      const line = source.slice(0, index).split("\n").length;
      return [`${path(file)}:${line}: use a safe sigo-platform function instead of unsafe`];
    });
}

/** Removes a TOML `#` comment that is not inside a quoted string. */
function stripTomlComment(line) {
  let quote = "";
  let escaped = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quote = "";
    } else if (quote === "'") {
      if (char === "'") quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "#") {
      return line.slice(0, index);
    }
  }
  return line;
}

/** True when a TOML value still has an open string, array, or inline table. */
function tomlValueOpen(text) {
  let quote = "";
  let escaped = false;
  let depth = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quote = "";
    } else if (quote === "'") {
      if (char === "'") quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "[" || char === "{") {
      depth++;
    } else if (char === "]" || char === "}") {
      depth = Math.max(0, depth - 1);
    }
  }
  return quote !== "" || depth > 0;
}

/** Minimal TOML table and key/value reader for Cargo manifests. */
function tomlStatements(source) {
  const statements = [];
  let section = "";
  let pending = null;
  const lines = source.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = stripTomlComment(lines[index]);
    const trimmed = line.trim();
    if (pending) {
      pending.value += `\n${line}`;
      if (!tomlValueOpen(pending.value)) {
        statements.push(pending);
        pending = null;
      }
      continue;
    }
    if (trimmed === "") continue;
    if (trimmed.startsWith("[[") && trimmed.endsWith("]]")) {
      section = trimmed;
      continue;
    }
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      section = trimmed.slice(1, -1).trim();
      continue;
    }
    const equals = trimmed.indexOf("=");
    if (equals === -1) continue;
    pending = {
      section,
      key: trimmed.slice(0, equals).trim(),
      value: trimmed.slice(equals + 1).trim(),
      line: index + 1,
    };
    if (!tomlValueOpen(pending.value)) {
      statements.push(pending);
      pending = null;
    }
  }
  if (pending) statements.push(pending);
  return statements;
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

/** Parses `{ workspace = true, features = [...] }` into its keys and raw values. */
function parseInlineTable(value) {
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  const entries = new Map();
  for (const part of splitTopLevel(trimmed.slice(1, -1))) {
    const equals = part.indexOf("=");
    if (equals === -1) continue;
    entries.set(part.slice(0, equals).trim(), part.slice(equals + 1).trim());
  }
  return entries;
}

function checkDependencyGroup(violations, manifest, group, workspaceDependencies) {
  if (group.props.get("workspace") !== "true") {
    violations.push(
      `${manifest}:${group.line}: dependency '${group.name}' must inherit from [workspace.dependencies]`,
    );
    return;
  }
  if (!workspaceDependencies.has(group.name)) {
    violations.push(
      `${manifest}:${group.line}: dependency '${group.name}' is not listed in [workspace.dependencies]`,
    );
  }
}

const DEPENDENCY_TABLE = /^(?:target\..+\.)?(?:dependencies|dev-dependencies|build-dependencies)$/;
const DEPENDENCY_SUBTABLE =
  /^(?:target\..+\.)?(?:dependencies|dev-dependencies|build-dependencies)\.(.+)$/;

const unquoteTomlKey = (key) => key.trim().replace(/^["']|["']$/g, "");

/** Every native crate declares workspace lints and inherits dependency versions from the root (ADR-0080). */
function checkManifestGovernance({ crates, path, read, root }) {
  const violations = [];
  const workspaceDependencies = new Set();
  for (const { section, key } of tomlStatements(read(join(root, "Cargo.toml")))) {
    if (section === "workspace.dependencies") {
      const dot = key.indexOf(".");
      workspaceDependencies.add(unquoteTomlKey(dot === -1 ? key : key.slice(0, dot)));
    } else if (section.startsWith("workspace.dependencies.")) {
      workspaceDependencies.add(unquoteTomlKey(section.slice("workspace.dependencies.".length)));
    }
  }
  for (const crate of crates) {
    const manifest = path(join(crate, "Cargo.toml"));
    const statements = tomlStatements(read(join(crate, "Cargo.toml")));
    const workspacesLints = statements.some(
      ({ section, key, value }) =>
        section === "lints" && key === "workspace" && value.trim() === "true",
    );
    if (!workspacesLints) {
      violations.push(`${manifest}:1: Cargo.toml must declare [lints] workspace = true`);
    }
    const sections = new Map();
    for (const statement of statements) {
      const { section } = statement;
      if (DEPENDENCY_TABLE.test(section)) {
        const key = statement.key;
        const dot = key.indexOf(".");
        const name = unquoteTomlKey(dot === -1 ? key : key.slice(0, dot));
        const prop = dot === -1 ? null : key.slice(dot + 1).trim();
        const groupKey = `${section}\0${name}`;
        if (!sections.has(groupKey)) {
          sections.set(groupKey, {
            section,
            name,
            line: statement.line,
            props: new Map(),
          });
        }
        const group = sections.get(groupKey);
        if (prop !== null) {
          group.props.set(prop, statement.value.trim());
        } else {
          const inline = parseInlineTable(statement.value);
          if (inline) {
            for (const [entryKey, value] of inline) group.props.set(entryKey, value.trim());
          }
        }
        continue;
      }
      const subtable = DEPENDENCY_SUBTABLE.exec(section);
      if (subtable) {
        if (!sections.has(section)) {
          sections.set(section, {
            section,
            name: unquoteTomlKey(subtable[1]),
            line: statement.line,
            props: new Map(),
          });
        }
        sections.get(section).props.set(statement.key, statement.value.trim());
      }
    }
    for (const group of sections.values()) {
      if (!DEPENDENCY_TABLE.test(group.section) && !DEPENDENCY_SUBTABLE.test(group.section)) {
        continue;
      }
      checkDependencyGroup(violations, manifest, group, workspaceDependencies);
    }
  }
  return violations;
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

/** Production code has no crate-level `#![allow(...)]` or `#![expect(...)]` exemptions for panic lints (ADR-0080). */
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
          !source.includes("panic"))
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
            if (/^(?:clippy::)?(?:unwrap_used|expect_used|panic)$/.test(name)) banned.add(name);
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

const RAW_SPAWN_RATCHET_REL = "tooling/check/rust-raw-spawn-ratchet.json";
const RAW_TOKIO_SPAWN =
  /(?<![A-Za-z0-9_])(?:::\s*)?tokio\s*::\s*(?:task\s*::\s*)?spawn(?![A-Za-z0-9_])/g;
const ALLOW_RAW_SPAWN_COMMENT = /\/\/\s*sigo-allow-raw-spawn:\s*\S/;

/** Returns true when `line` (1-based) or a contiguous preceding `//` comment line carries a non-empty `sigo-allow-raw-spawn: <reason>`. */
function hasRawSpawnExemption(sourceLines, lineNumber) {
  const index = lineNumber - 1;
  if (ALLOW_RAW_SPAWN_COMMENT.test(sourceLines[index] ?? "")) return true;
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const trimmed = sourceLines[cursor].trim();
    if (!trimmed.startsWith("//")) break;
    if (ALLOW_RAW_SPAWN_COMMENT.test(trimmed)) return true;
  }
  return false;
}

/** Finds 1-based line numbers of unexempted bare `tokio::spawn(` / `tokio::task::spawn(` calls. */
function findRawTokioSpawnLines(source, prodText) {
  const lines = [];
  const sourceLines = source.split(/\r?\n/);
  RAW_TOKIO_SPAWN.lastIndex = 0;
  let match;
  while ((match = RAW_TOKIO_SPAWN.exec(prodText)) !== null) {
    let cursor = skipSpaceAndComments(prodText, match.index + match[0].length);
    if (prodText[cursor] === ":" && prodText[cursor + 1] === ":") {
      cursor = skipSpaceAndComments(prodText, cursor + 2);
      if (prodText[cursor] === "<") {
        const close = matchingClose(prodText, cursor, "<", ">");
        if (close === -1) continue;
        cursor = skipSpaceAndComments(prodText, close);
      }
    }
    if (prodText[cursor] !== "(") continue;
    const lineNumber = prodText.slice(0, match.index).split("\n").length;
    if (!hasRawSpawnExemption(sourceLines, lineNumber)) {
      lines.push(lineNumber);
    }
  }
  return lines;
}

/** Parses optional shrink-only ratchet JSON `{ "files": { "<rel-path>": <positive-int> } }`. */
function loadRawSpawnRatchet(root, read) {
  const ratchetFile = join(root, RAW_SPAWN_RATCHET_REL);
  if (!existsSync(ratchetFile)) return { files: new Map(), violations: [] };
  let parsed;
  try {
    parsed = JSON.parse(read(ratchetFile));
  } catch (error) {
    return {
      files: new Map(),
      violations: [`${RAW_SPAWN_RATCHET_REL}:1: invalid JSON: ${error.message}`],
    };
  }
  if (!parsed || typeof parsed !== "object" || !parsed.files || typeof parsed.files !== "object") {
    return {
      files: new Map(),
      violations: [`${RAW_SPAWN_RATCHET_REL}:1: expected top-level { "files": { ... } }`],
    };
  }
  const files = new Map();
  const violations = [];
  let prev = null;
  for (const [filePath, count] of Object.entries(parsed.files)) {
    if (!Number.isInteger(count) || count < 1) {
      violations.push(
        `${RAW_SPAWN_RATCHET_REL}:1: ratchet count for '${filePath}' must be a positive integer`,
      );
      continue;
    }
    if (prev !== null && filePath.localeCompare(prev) < 0) {
      violations.push(
        `${RAW_SPAWN_RATCHET_REL}:1: ratchet keys must be sorted alphabetically ('${filePath}' appears after '${prev}')`,
      );
    }
    files.set(filePath, count);
    prev = filePath;
  }
  return { files, violations };
}

/** Production code rejects bare `tokio::spawn(` / `tokio::task::spawn(` (ADR-0082 section 5). */
function checkRawTokioSpawn({ crates, path, read, root }) {
  const { files: ratchet, violations } = loadRawSpawnRatchet(root, read);
  if (violations.length > 0) return violations;

  const actualByFile = new Map();
  for (const crate of crates) {
    for (const file of rustFiles(join(crate, "src"))) {
      const source = read(file);
      if (
        !source.includes("tokio") ||
        !source.includes("spawn") ||
        findRawTokioSpawnLines(source, source).length === 0
      ) {
        continue;
      }
      if (testOnlyFiles(crate, read).has(file)) continue;
      const prod = productionView(source);
      const lines = findRawTokioSpawnLines(source, prod);
      if (lines.length > 0) {
        actualByFile.set(path(file), lines);
      }
    }
  }

  for (const [relPath, lines] of actualByFile) {
    const allowed = ratchet.get(relPath);
    if (allowed === undefined) {
      for (const line of lines) {
        violations.push(
          `${relPath}:${line}: production code must not call bare tokio::spawn (use TaskTracker::spawn or JoinSet::spawn)`,
        );
      }
    } else if (lines.length > allowed) {
      for (const line of lines) {
        violations.push(
          `${relPath}:${line}: bare tokio::spawn exceeds ratchet budget (${lines.length} > ${allowed}); use TaskTracker::spawn or JoinSet::spawn`,
        );
      }
    } else if (lines.length < allowed) {
      violations.push(
        `${RAW_SPAWN_RATCHET_REL}:1: shrink ratchet budget for '${relPath}' from ${allowed} to ${lines.length}`,
      );
    }
  }

  for (const relPath of ratchet.keys()) {
    if (!actualByFile.has(relPath)) {
      violations.push(
        `${RAW_SPAWN_RATCHET_REL}:1: remove stale ratchet entry '${relPath}' (actual bare tokio::spawn count is 0)`,
      );
    }
  }

  return violations;
}

const RULES = [
  checkCrateRoots,
  checkAuxiliaryTargets,
  checkManifestGovernance,
  checkStringResults,
  checkCrateLintAllows,
  checkDomainCodesSync,
  checkRawTokioSpawn,
];

const root = resolve(process.argv[2] ?? fileURLToPath(new URL("../..", import.meta.url)));
const cratesDirectory = join(root, "crates");
const crates = readdirSync(cratesDirectory)
  .map((name) => join(cratesDirectory, name))
  .filter((crate) => existsSync(join(crate, "Cargo.toml")));
if (crates.length === 0) throw new Error(`No crates found in ${cratesDirectory}`);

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
  console.error(`Rust source rules failed (ADR-0079, ADR-0080):\n${violations.join("\n")}`);
  process.exitCode = 1;
}

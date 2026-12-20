// Static source rules for the native Rust crates, run first by `pnpm rust:check` (ADR-0079, ADR-0080, ADR-0082).
// Usage: node tooling/check/rust-invariants.mjs [workspace root]
// It reads source text and one `cargo metadata` call only. Add a rule by appending to RULES.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { checkDomainCodesSync } from "./domain-codes.mjs";

const FORBID_UNSAFE = "#![forbid(unsafe_code)]";
/** Crate roots that may contain `unsafe`, with the attributes each must carry instead (ADR-0079, ADR-0087). */
const UNSAFE_ROOTS = {
  "crates/sigo-platform/src/lib.rs": [
    "#![deny(clippy::undocumented_unsafe_blocks)]",
    "#![deny(unsafe_op_in_unsafe_fn)]",
  ],
  "crates/sigo-vt-sys/src/lib.rs": [
    "#![deny(clippy::undocumented_unsafe_blocks)]",
    "#![deny(unsafe_op_in_unsafe_fn)]",
  ],
  "apps/desktop/ext/sigo-native/src/lib.rs": [
    "#![deny(clippy::undocumented_unsafe_blocks)]",
    "#![deny(unsafe_op_in_unsafe_fn)]",
  ],
  // Only the Linux musl mimalloc setup.
  "crates/sigo/src/main.rs": [
    '#![cfg_attr(not(all(target_os = "linux", target_env = "musl")), forbid(unsafe_code))]',
  ],
};

/** Designated AppKit modules inside `sigo-native` where `unsafe` is permitted (ADR-0087 section 3). */
const SIGO_NATIVE_UNSAFE_MODULE =
  /^apps\/desktop\/ext\/sigo-native\/src\/(?:appkit\/|pane_surface\.rs$|text_input\.rs$|web_surface\.rs$)/;

const NSH_CRATE_NAME = /^nsh(?:-|$)/;
const MACHINE_CRATE_NAME = /^sigo-.+-machine$/;
const DESKTOP_CLIENT_CRATE_NAME = /^sigo-(?!service-).+-client$/;
const FORBIDDEN_MACHINE_DEPS = new Set([
  "tokio",
  "tokio-util",
  "tokio-stream",
  "tokio-tungstenite",
  "async-std",
  "smol",
  "futures",
  "futures-util",
  "futures-core",
  "futures-io",
  "futures-executor",
  "mio",
  "reqwest",
  "hyper",
  "hyper-util",
  "ureq",
  "rusqlite",
  "socket2",
  "rustls",
  "secret-service",
  "security-framework",
  "sigo-platform",
  "sigo-channel",
  "sigo-rpc",
  "sigo-service-client",
  "sigo-store",
  "herdr-client",
]);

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
      const rel = path(crate);
      if (rel === "crates/sigo-platform" || rel === "crates/sigo-vt-sys") return [];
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

/** Inside `sigo-native`, only designated AppKit modules may use `unsafe` (ADR-0087 section 3). */
function checkSigoNativeUnsafeQuarantine({ crates, path, read }) {
  const violations = [];
  for (const crate of crates) {
    if (path(crate) !== "apps/desktop/ext/sigo-native") continue;
    for (const file of rustFiles(join(crate, "src"))) {
      const rel = path(file);
      if (SIGO_NATIVE_UNSAFE_MODULE.test(rel)) continue;
      const source = read(file);
      if (!source.includes("unsafe")) continue;
      const index = code(source).search(/\bunsafe\b/);
      if (index === -1) continue;
      const line = source.slice(0, index).split("\n").length;
      violations.push(
        `${rel}:${line}: unsafe in sigo-native is quarantined to designated AppKit modules (src/appkit/, pane_surface.rs, text_input.rs, web_surface.rs; ADR-0087 section 3)`,
      );
    }
  }
  return violations;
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
function findRawTokioSpawnLines(source, prodText, { allowExemption = true } = {}) {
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
    if (!allowExemption || !hasRawSpawnExemption(sourceLines, lineNumber)) {
      lines.push(lineNumber);
    }
  }
  return lines;
}

/** Production code rejects bare `tokio::spawn(` / `tokio::task::spawn(` (ADR-0082 section 5, ADR-0087 section 10). */
function checkRawTokioSpawn({ crates, path, read }) {
  const violations = [];
  for (const crate of crates) {
    const name = basename(crate);
    const allowExemption = !MACHINE_CRATE_NAME.test(name) && !DESKTOP_CLIENT_CRATE_NAME.test(name);
    for (const file of rustFiles(join(crate, "src"))) {
      const source = read(file);
      if (
        !source.includes("tokio") ||
        !source.includes("spawn") ||
        findRawTokioSpawnLines(source, source, { allowExemption }).length === 0
      ) {
        continue;
      }
      if (testOnlyFiles(crate, read).has(file)) continue;
      const prod = productionView(source);
      for (const line of findRawTokioSpawnLines(source, prod, { allowExemption })) {
        violations.push(
          `${path(file)}:${line}: production code must not call bare tokio::spawn (use TaskTracker::spawn or JoinSet::spawn)`,
        );
      }
    }
  }
  return violations;
}

/** Client and machine crates must never create OS threads directly (ADR-0087 sections 3 & 10). */
function checkNoClientMachineStdThread({ crates, path, read }) {
  const violations = [];
  const stdThreadPattern =
    /(?<![A-Za-z0-9_])(?:::\s*)?std\s*::\s*thread\s*::\s*(?:spawn|Builder)\b/g;
  const importedThreadPattern = /\bthread\s*::\s*(?:spawn|Builder)\b/g;
  for (const crate of crates) {
    const name = basename(crate);
    if (!MACHINE_CRATE_NAME.test(name) && !DESKTOP_CLIENT_CRATE_NAME.test(name)) continue;
    for (const file of rustFiles(join(crate, "src"))) {
      const source = read(file);
      if (!source.includes("thread")) continue;
      if (testOnlyFiles(crate, read).has(file)) continue;
      const prod = productionView(source);
      const importsStdThread = /\buse\s+(?:::\s*)?std\s*::\s*(?:thread\b|\{[^}]*\bthread\b)/.test(
        prod,
      );
      const patterns = importsStdThread
        ? [stdThreadPattern, importedThreadPattern]
        : [stdThreadPattern];
      const reported = new Set();
      for (const pattern of patterns) {
        pattern.lastIndex = 0;
        let match;
        while ((match = pattern.exec(prod)) !== null) {
          const line = prod.slice(0, match.index).split("\n").length;
          if (reported.has(line)) continue;
          reported.add(line);
          violations.push(
            `${path(file)}:${line}: client and machine crates must not create std::thread threads (sigo-native owns threads; ADR-0087 section 10)`,
          );
        }
      }
    }
  }
  return violations;
}

const DEPENDENCY_SECTION_BY_KIND = {
  normal: /^(?:target\..+\.)?dependencies(?:\.(.+))?$/,
  dev: /^(?:target\..+\.)?dev-dependencies(?:\.(.+))?$/,
  build: /^(?:target\..+\.)?build-dependencies(?:\.(.+))?$/,
};

/** Line of the first `[<kind> dependencies]` entry or subtable naming `key`, for error locations; 1 when absent. */
function dependencyLine(manifestSource, key, kind) {
  const sectionPattern = DEPENDENCY_SECTION_BY_KIND[kind ?? "normal"];
  for (const statement of tomlStatements(manifestSource)) {
    const match = sectionPattern.exec(statement.section);
    if (!match) continue;
    const name = match[1] ?? statement.key.split(".")[0];
    if (unquoteTomlKey(name) === key) return statement.line;
  }
  return 1;
}

/**
 * Declared dependencies of a workspace crate from `cargo metadata` (renames and target tables resolved by Cargo).
 * Returns [] when metadata is unavailable; that failure is reported once by `checkCargoMetadata`.
 */
function crateDependencies({ crate, metadata, path, read }, { includeDev }) {
  if (!metadata) return [];
  const manifestRel = path(join(crate, "Cargo.toml"));
  const normalize = (file) => relative(metadata.workspace_root, file).split(sep).join("/");
  const pkg = metadata.packages.find(
    (candidate) => normalize(candidate.manifest_path) === manifestRel,
  );
  if (!pkg) return [];
  const source = read(join(crate, "Cargo.toml"));
  const seen = new Set();
  const deps = [];
  for (const dep of pkg.dependencies) {
    if (dep.kind === "dev" && !includeDev) continue;
    const key = dep.rename ?? dep.name;
    const line = dependencyLine(source, key, dep.kind);
    const dedupeKey = `${dep.name}\0${line}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    deps.push({ name: dep.name, line });
  }
  return deps;
}

/** Enforces that `nsh*` crates appear only in `apps/desktop/ext/sigo-native` (ADR-0087 section 10). */
function checkNshQuarantine({ crates, metadata, path, read }) {
  const violations = [];
  for (const crate of crates) {
    if (path(crate) === "apps/desktop/ext/sigo-native") continue;
    const manifestRel = path(join(crate, "Cargo.toml"));
    const deps = crateDependencies({ crate, metadata, path, read }, { includeDev: true });
    for (const dep of deps) {
      if (NSH_CRATE_NAME.test(dep.name)) {
        violations.push(
          `${manifestRel}:${dep.line}: nsh crate '${dep.name}' may only appear in apps/desktop/ext/sigo-native's dependency tree (ADR-0087 section 10)`,
        );
      }
    }
  }
  return violations;
}

/** Enforces that `sigo-*-machine` crates remain sans-IO (ADR-0087 sections 9 & 10). */
function checkMachineCratesSansIo({ crates, metadata, path, read }) {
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
    const manifestRel = path(join(crate, "Cargo.toml"));
    const deps = crateDependencies({ crate, metadata, path, read }, { includeDev: false });
    for (const dep of deps) {
      if (FORBIDDEN_MACHINE_DEPS.has(dep.name) || NSH_CRATE_NAME.test(dep.name)) {
        violations.push(
          `${manifestRel}:${dep.line}: machine crate '${name}' must stay sans-IO and cannot depend on '${dep.name}' (ADR-0087 section 10)`,
        );
      }
    }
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
function checkNoProtocolLeakage({ crates, metadata, path, read }) {
  const violations = [];
  for (const crate of crates) {
    const relCrate = path(crate);
    const name = basename(crate);
    if (relCrate === "apps/desktop/ext/sigo-native") {
      const manifestRel = path(join(crate, "Cargo.toml"));
      for (const dep of crateDependencies({ crate, metadata, path, read }, { includeDev: false })) {
        if (dep.name === "sigo-protocol") {
          violations.push(
            `${manifestRel}:${dep.line}: sigo-native must not depend on sigo-protocol; generated protocol types stay inside client crates (ADR-0087 section 10)`,
          );
        }
      }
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

/** Validates transitive dependency invariants from resolved `cargo metadata` (ADR-0087 section 10). */
export function validateResolvedDependencyInvariants({ metadata, root }) {
  const violations = [];
  const packages = metadata?.packages ?? [];
  const nodes = metadata?.resolve?.nodes ?? [];
  if (packages.length === 0 || nodes.length === 0) return violations;

  const pkgById = new Map(packages.map((pkg) => [pkg.id, pkg]));
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const workspaceRoot = metadata.workspace_root ?? root;
  const normalize = (file) => relative(workspaceRoot, file).split(sep).join("/");

  const workspaceMemberIds = new Set(metadata.workspace_members ?? []);
  for (const memberId of workspaceMemberIds) {
    const pkg = pkgById.get(memberId);
    if (!pkg) continue;
    const manifestRel = normalize(pkg.manifest_path);
    const isNative = manifestRel === "apps/desktop/ext/sigo-native/Cargo.toml";
    const isMachine = MACHINE_CRATE_NAME.test(pkg.name);
    if (isNative) continue;

    // BFS over non-dev transitive dependencies (normal & build).
    const visited = new Set([memberId]);
    const queue = [memberId];
    while (queue.length > 0) {
      const currentId = queue.shift();
      const node = nodeById.get(currentId);
      if (!node) continue;
      for (const dep of node.deps ?? []) {
        const hasNonDevKind =
          !Array.isArray(dep.dep_kinds) ||
          dep.dep_kinds.length === 0 ||
          dep.dep_kinds.some((k) => k.kind !== "dev");
        if (!hasNonDevKind) continue;
        if (!visited.has(dep.pkg)) {
          visited.add(dep.pkg);
          queue.push(dep.pkg);
        }
      }
    }

    for (const depId of visited) {
      if (depId === memberId) continue;
      const depPkg = pkgById.get(depId);
      if (!depPkg) continue;
      if (NSH_CRATE_NAME.test(depPkg.name)) {
        violations.push(
          `${manifestRel}:1: transitive nsh crate '${depPkg.name}' is forbidden outside apps/desktop/ext/sigo-native (ADR-0087 section 10)`,
        );
      }
      if (
        isMachine &&
        (FORBIDDEN_MACHINE_DEPS.has(depPkg.name) || NSH_CRATE_NAME.test(depPkg.name))
      ) {
        violations.push(
          `${manifestRel}:1: machine crate '${pkg.name}' transitively depends on async/IO crate '${depPkg.name}' (ADR-0087 section 10)`,
        );
      }
    }
  }
  return violations;
}

/** Runs resolved dependency graph invariants; metadata carries `resolve` only when `Cargo.lock` exists. */
function checkResolvedDependencies({ metadata, root }) {
  return metadata ? validateResolvedDependencyInvariants({ metadata, root }) : [];
}

/**
 * Resolves the locked workspace graph, allowing Cargo to fetch dependencies on a fresh checkout.
 * Fixtures without a lockfile only need declared dependencies and can run offline.
 * @returns {{metadata: object} | {error: string}}
 */
function loadCargoMetadata(root) {
  const args = [
    "metadata",
    ...(existsSync(join(root, "Cargo.lock")) ? ["--locked"] : ["--no-deps", "--offline"]),
    "--format-version",
    "1",
  ];
  try {
    const output = execFileSync("cargo", args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { metadata: JSON.parse(output) };
  } catch (error) {
    const detail = error.stderr?.trim() || error.message;
    return {
      error: `Cargo.toml:1: cargo ${args.join(" ")} failed while checking Cargo dependency rules: ${detail}`,
    };
  }
}

/** Strict 5-layer Cargo crate hierarchy for native `crates/*` and `apps/desktop/ext/*` members (ADR-0082 section 1, ADR-0087 section 3). */
const CRATE_LAYERS = {
  // Layer 0 -- Foundation (ADR-0079)
  "sigo-types": 0,
  "sigo-platform": 0,

  // Layer 1 -- Transport, Framing, Storage, External Clients, and Desktop VT/Renderer
  "herdr-client": 1,
  "sigo-channel": 1,
  "sigo-explainer-capture": 1,
  "sigo-records": 1,
  "sigo-release": 1,
  "sigo-rpc": 1,
  "sigo-service-client": 1,
  "sigo-store": 1,
  "sigo-terminal-renderer": 1,
  "sigo-vt": 1,
  "sigo-vt-sys": 1,

  // Layer 2 -- Control-Plane Contract, Shared Host Core, Shared Relay Initiator, and Sans-IO Client State Machines
  "sigo-protocol": 2,
  "sigo-host-core": 2,
  "sigo-relay-initiator": 2,
  "sigo-environment-machine": 2,
  "sigo-terminal-machine": 2,
  "sigo-layout-machine": 2,

  // Layer 3 -- Bounded-Context Domain Crates (Host-daemon, Runtime, and Desktop Client)
  "sigo-access": 3,
  "sigo-workspace-replica": 3,
  "sigo-terminal-streams": 3,
  "sigo-workbench": 3,
  "sigo-files": 3,
  "sigo-conversations": 3,
  "sigo-inbox": 3,
  "sigo-notifications": 3,
  "sigo-peer-environment": 3,
  "sigo-model-access": 3,
  "sigo-connectors": 3,
  "sigo-routines": 3,
  "sigo-skills": 3,
  "sigo-bots": 3,
  "sigo-account-client": 3,
  "sigo-environment-client": 3,
  "sigo-terminal-client": 3,
  "sigo-layout-client": 3,
  "sigo-conversation-client": 3,
  "sigo-shell-client": 3,

  // Layer 4 -- Thin Process Assembly Shells, Binary Entrypoint, and Desktop nshm Composition Root
  "sigo-daemon": 4,
  "sigo-runtime": 4,
  "sigo-cli": 4,
  sigo: 4,
  "sigo-native": 4,
};

/** On-demand Runtime domain crates that `sigo-daemon` may never depend on (ADR-0082 section 1). */
const RUNTIME_DOMAIN_CRATES = [
  "sigo-model-access",
  "sigo-connectors",
  "sigo-routines",
  "sigo-skills",
  "sigo-bots",
];

/** Desktop client/machine/VT/renderer/native branch crates that daemon and CLI crates never depend on (ADR-0087 sections 3 & 10). */
const DESKTOP_BRANCH_CRATES = [
  "sigo-vt-sys",
  "sigo-vt",
  "sigo-terminal-renderer",
  "sigo-environment-machine",
  "sigo-terminal-machine",
  "sigo-layout-machine",
  "sigo-account-client",
  "sigo-environment-client",
  "sigo-terminal-client",
  "sigo-layout-client",
  "sigo-conversation-client",
  "sigo-shell-client",
  "sigo-native",
];

/** Host daemon, runtime, and CLI crates that must stay independent of the Desktop client branch. */
const DAEMON_BRANCH_CRATES = [
  "sigo-host-core",
  "sigo-access",
  "sigo-workspace-replica",
  "sigo-terminal-streams",
  "sigo-workbench",
  "sigo-files",
  "sigo-conversations",
  "sigo-inbox",
  "sigo-notifications",
  "sigo-peer-environment",
  ...RUNTIME_DOMAIN_CRATES,
  "sigo-daemon",
  "sigo-runtime",
  "sigo-cli",
  "sigo",
];

/** Explicitly forbidden cross-process and cross-boundary edges (ADR-0082 sections 1 & 5, ADR-0087 sections 3 & 10). */
const FORBIDDEN_DAG_EDGES = new Set([
  "sigo-daemon -> sigo-runtime",
  "sigo-daemon -> sigo-cli",
  "sigo-daemon -> sigo",
  ...RUNTIME_DOMAIN_CRATES.map((crate) => `sigo-daemon -> ${crate}`),
  "sigo-runtime -> sigo-daemon",
  "sigo-runtime -> sigo-cli",
  "sigo-runtime -> sigo",
  "sigo-cli -> sigo-daemon",
  "sigo-cli -> sigo-runtime",
  "sigo-cli -> sigo",
  ...DAEMON_BRANCH_CRATES.flatMap((from) => DESKTOP_BRANCH_CRATES.map((to) => `${from} -> ${to}`)),
  "sigo-native -> sigo-daemon",
  "sigo-native -> sigo-runtime",
  "sigo-native -> sigo-cli",
  "sigo-native -> sigo",
  "sigo-native -> sigo-protocol",
]);

/** Allowlisted unidirectional intra-layer edges (ADR-0082 sections 1 & 5, ADR-0087 section 3). */
const ALLOWED_SAME_LAYER_EDGES = new Set([
  // Layer 0b -> Layer 0a
  "sigo-platform -> sigo-types",
  // Layer 1 transport stack and desktop VT wrapper
  "sigo-rpc -> sigo-channel",
  "sigo-vt -> sigo-vt-sys",
  // Layer 2 host core and shared relay initiator on top of protocol contracts
  "sigo-host-core -> sigo-protocol",
  "sigo-relay-initiator -> sigo-protocol",
  // Layer 3 allowlisted unidirectional domain edges
  "sigo-workbench -> sigo-terminal-streams",
  "sigo-notifications -> sigo-inbox",
  "sigo-bots -> sigo-model-access",
  "sigo-bots -> sigo-connectors",
  "sigo-bots -> sigo-routines",
  "sigo-bots -> sigo-skills",
  "sigo-terminal-client -> sigo-environment-client",
  "sigo-layout-client -> sigo-environment-client",
  "sigo-conversation-client -> sigo-environment-client",
  "sigo-shell-client -> sigo-account-client",
  "sigo-shell-client -> sigo-environment-client",
  "sigo-shell-client -> sigo-layout-client",
  "sigo-shell-client -> sigo-conversation-client",
  // Layer 4 binary entrypoint dispatching to shells
  "sigo -> sigo-cli",
  "sigo -> sigo-daemon",
  "sigo -> sigo-runtime",
]);

/** Validates a native workspace crate dependency graph against ADR-0082 layering rules. */
export function validateCargoDagGraph({ crates }) {
  const violations = [];

  for (const crate of crates) {
    const fromLayer = CRATE_LAYERS[crate.name];
    if (fromLayer === undefined) {
      violations.push(
        `${crate.manifest}:1: native crate '${crate.name}' is not assigned a layer in CRATE_LAYERS (ADR-0082)`,
      );
      continue;
    }
    for (const dep of crate.deps) {
      if (dep === crate.name) continue;
      const toLayer = CRATE_LAYERS[dep];
      if (toLayer === undefined) continue;
      const edge = `${crate.name} -> ${dep}`;
      if (FORBIDDEN_DAG_EDGES.has(edge)) {
        violations.push(`${crate.manifest}:1: forbidden Cargo DAG edge '${edge}' (ADR-0082)`);
        continue;
      }
      if (fromLayer > toLayer) continue;
      if (fromLayer === toLayer && ALLOWED_SAME_LAYER_EDGES.has(edge)) continue;
      violations.push(
        `${crate.manifest}:1: Cargo DAG violation '${edge}' (Layer ${fromLayer} -> Layer ${toLayer} is not allowed; ADR-0082)`,
      );
    }
  }
  return violations;
}

/** Layer 3 domain crate roots expose only a minimal facade, never internal store/rpc modules. */
function checkFacadeEncapsulation({ crates, path, read }) {
  const violations = [];
  for (const crate of crates) {
    const name = basename(crate);
    if (CRATE_LAYERS[name] !== 3) continue;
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

/** Enforces the 5-layer Cargo workspace DAG over workspace members (ADR-0082 section 5). */
function checkCargoDag({ metadata, path }) {
  if (!metadata) return [];
  const normalize = (file) => relative(metadata.workspace_root, file).split(sep).join("/");
  const members = new Set(metadata.workspace_members);
  const nativePackages = metadata.packages.filter((pkg) => {
    if (!members.has(pkg.id)) return false;
    const manifest = normalize(pkg.manifest_path);
    return manifest.startsWith("crates/") || manifest.startsWith("apps/desktop/ext/");
  });
  const nameByDir = new Map(
    nativePackages.map((pkg) => [dirname(normalize(pkg.manifest_path)), pkg.name]),
  );
  const crates = nativePackages.map((pkg) => {
    const deps = new Set();
    for (const dep of pkg.dependencies) {
      if (!dep.path) continue;
      const target = nameByDir.get(normalize(dep.path));
      if (target) deps.add(target);
    }
    return {
      name: pkg.name,
      manifest: path(pkg.manifest_path),
      deps: [...deps].toSorted((a, b) => a.localeCompare(b)),
    };
  });

  return validateCargoDagGraph({ crates });
}
const RULES = [
  checkCrateRoots,
  checkAuxiliaryTargets,
  checkSigoNativeUnsafeQuarantine,
  checkManifestGovernance,
  checkCargoDag,
  checkNshQuarantine,
  checkMachineCratesSansIo,
  checkNoProtocolLeakage,
  checkResolvedDependencies,
  checkStringResults,
  checkCrateLintAllows,
  checkDomainCodesSync,
  checkRawTokioSpawn,
  checkNoClientMachineStdThread,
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
  const cargo = loadCargoMetadata(root);
  const workspace = {
    root,
    crates,
    metadata: cargo.metadata ?? null,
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
  const violations = [
    ...(cargo.error ? [cargo.error] : []),
    ...RULES.flatMap((rule) => rule(workspace)),
  ];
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

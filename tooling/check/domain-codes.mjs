// Generates and verifies `crates/sigo-types/src/error/codes.rs` from
// `proto/sigo/rpc/v1/domain_codes.json` (ADR-0081 section 5, ADR-0084 section 3).
//
// Usage:
//   node tooling/check/domain-codes.mjs          # verify sync (default)
//   node tooling/check/domain-codes.mjs --check  # verify sync
//   node tooling/check/domain-codes.mjs --write  # regenerate crates/sigo-types/src/error/codes.rs
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const DOMAIN_CODES_JSON_REL = "proto/sigo/rpc/v1/domain_codes.json";
export const RUST_CODES_RS_REL = "crates/sigo-types/src/error/codes.rs";
export const TS_CODES_TS_REL = "packages/daemon-protocol/src/gen/domain-codes.ts";

const VALID_CODE = /^[a-z][a-z0-9_]*$/;

/** Validates the parsed `domain_codes.json` payload and returns its canonical list of codes. */
export function parseDomainCodesJson(raw, sourcePath = DOMAIN_CODES_JSON_REL) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {
      codes: [],
      violations: [`${sourcePath}:1: invalid JSON: ${error.message}`],
    };
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.codes)) {
    return {
      codes: [],
      violations: [`${sourcePath}:1: expected top-level { "codes": string[] }`],
    };
  }

  const violations = [];
  const seen = new Set();
  const codes = [];
  let prev = null;
  for (const entry of parsed.codes) {
    if (typeof entry !== "string" || !VALID_CODE.test(entry)) {
      violations.push(
        `${sourcePath}:1: domain code ${JSON.stringify(entry)} must match ${VALID_CODE}`,
      );
      continue;
    }
    if (seen.has(entry)) {
      violations.push(`${sourcePath}:1: duplicate domain code '${entry}'`);
      continue;
    }
    if (prev !== null && entry.localeCompare(prev) < 0) {
      violations.push(
        `${sourcePath}:1: domain codes must be sorted alphabetically ('${entry}' appears after '${prev}')`,
      );
    }
    seen.add(entry);
    codes.push(entry);
    prev = entry;
  }

  if (codes.length === 0 && violations.length === 0) {
    violations.push(`${sourcePath}:1: domain codes list must not be empty`);
  }
  return { codes, violations };
}

/** Renders the canonical Rust module for `crates/sigo-types/src/error/codes.rs`. */
export function renderRustDomainCodes(codes) {
  const lines = [
    "// @generated from proto/sigo/rpc/v1/domain_codes.json by tooling/check/domain-codes.mjs.",
    "// Do not edit by hand; run `node tooling/check/domain-codes.mjs --write`.",
    "",
    "//! Canonical Sigo domain error codes (ADR-0081 section 5).",
    "",
  ];
  for (const code of codes) {
    lines.push(`pub const ${code.toUpperCase()}: &str = ${JSON.stringify(code)};`);
  }
  lines.push("");
  lines.push("/// Every canonical domain error code in sorted order.");
  lines.push("pub const ALL: &[&str] = &[");
  for (const code of codes) {
    lines.push(`    ${code.toUpperCase()},`);
  }
  lines.push("];");
  lines.push("");
  return lines.join("\n");
}

/** Renders the canonical TypeScript module for `packages/daemon-protocol/src/gen/domain-codes.ts`. */
export function renderTsDomainCodes(codes) {
  const lines = [
    "// @generated from proto/sigo/rpc/v1/domain_codes.json by packages/daemon-protocol/scripts/generate.mjs.",
    "// Do not edit by hand; run `pnpm proto:gen`.",
    "",
    "export const DOMAIN_CODES = {",
  ];
  for (const code of codes) {
    lines.push(`  ${code.toUpperCase()}: ${JSON.stringify(code)},`);
  }
  lines.push("} as const;");
  lines.push("");
  lines.push("export type DomainCode = (typeof DOMAIN_CODES)[keyof typeof DOMAIN_CODES];");
  lines.push("");
  return lines.join("\n");
}

/** Checks that `proto/sigo/rpc/v1/domain_codes.json` matches Rust `codes.rs` and generated TS `domain-codes.ts` (when present). */
export function checkDomainCodesSync({ root, read = (file) => readFileSync(file, "utf8") }) {
  const jsonFile = join(root, DOMAIN_CODES_JSON_REL);
  const rustFile = join(root, RUST_CODES_RS_REL);
  const tsFile = join(root, TS_CODES_TS_REL);
  const hasJson = existsSync(jsonFile);
  const hasTypesCrate = existsSync(join(root, "crates/sigo-types/Cargo.toml"));
  const hasTsFile = existsSync(tsFile);
  if (!hasJson && !hasTypesCrate && !hasTsFile) {
    return [];
  }
  if (!hasJson) {
    return [`${DOMAIN_CODES_JSON_REL}:1: missing domain codes source of truth`];
  }
  const { codes, violations } = parseDomainCodesJson(read(jsonFile), DOMAIN_CODES_JSON_REL);
  if (violations.length > 0) {
    return violations;
  }
  const syncViolations = [];
  const expectedRust = renderRustDomainCodes(codes);
  if (!existsSync(rustFile)) {
    syncViolations.push(
      `${RUST_CODES_RS_REL}:1: missing generated Rust domain codes; run \`node tooling/check/domain-codes.mjs --write\``,
    );
  } else if (read(rustFile) !== expectedRust) {
    syncViolations.push(
      `${RUST_CODES_RS_REL}:1: out of sync with ${DOMAIN_CODES_JSON_REL}; run \`node tooling/check/domain-codes.mjs --write\``,
    );
  }
  if (hasTsFile) {
    const expectedTs = renderTsDomainCodes(codes);
    if (read(tsFile) !== expectedTs) {
      syncViolations.push(
        `${TS_CODES_TS_REL}:1: out of sync with ${DOMAIN_CODES_JSON_REL}; run \`pnpm proto:gen\``,
      );
    }
  }
  return syncViolations;
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const args = process.argv.slice(2);
  let write = false;
  let rootArg = null;
  for (const arg of args) {
    if (arg === "--write") write = true;
    else if (arg === "--check") write = false;
    else if (!arg.startsWith("-") && rootArg === null) rootArg = arg;
    else {
      console.error(
        "Usage: node tooling/check/domain-codes.mjs [--check|--write] [workspace root]",
      );
      process.exit(2);
    }
  }
  const root = resolve(rootArg ?? fileURLToPath(new URL("../..", import.meta.url)));
  if (write) {
    const jsonFile = join(root, DOMAIN_CODES_JSON_REL);
    const { codes, violations } = parseDomainCodesJson(
      readFileSync(jsonFile, "utf8"),
      DOMAIN_CODES_JSON_REL,
    );
    if (violations.length > 0) {
      console.error(violations.join("\n"));
      process.exit(1);
    }
    const rustFile = join(root, RUST_CODES_RS_REL);
    mkdirSync(dirname(rustFile), { recursive: true });
    writeFileSync(rustFile, renderRustDomainCodes(codes), "utf8");
  } else {
    const violations = checkDomainCodesSync({ root });
    if (violations.length > 0) {
      console.error(violations.join("\n"));
      process.exit(1);
    }
  }
}

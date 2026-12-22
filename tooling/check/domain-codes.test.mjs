import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, test } from "vitest";

import { checkDomainCodesSync, renderRustDomainCodes } from "./domain-codes.mjs";

const REPOSITORY = fileURLToPath(new URL("../..", import.meta.url));
const VALID_JSON = `${JSON.stringify({ codes: ["alpha_error", "beta_error"] }, null, 2)}\n`;
const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Violations for a workspace holding `files`. */
function check(files) {
  const root = mkdtempSync(join(tmpdir(), "sigo-domain-codes-"));
  roots.push(root);
  for (const [path, source] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), source);
  }
  return checkDomainCodesSync({ root });
}

test("the repository's domain codes are in sync", () => {
  assert.deepEqual(checkDomainCodesSync({ root: REPOSITORY }), []);
});

test("generated Rust codes must exist and match domain_codes.json", () => {
  assert.deepEqual(check({ "proto/sigo/rpc/v1/domain_codes.json": VALID_JSON }), [
    "crates/sigo-types/src/error/codes.rs:1: missing generated Rust domain codes; run `node tooling/check/domain-codes.mjs --write`",
  ]);
  assert.deepEqual(
    check({
      "proto/sigo/rpc/v1/domain_codes.json": VALID_JSON,
      "crates/sigo-types/src/error/codes.rs": 'pub const ALPHA_ERROR: &str = "alpha_error";\n',
    }),
    [
      "crates/sigo-types/src/error/codes.rs:1: out of sync with proto/sigo/rpc/v1/domain_codes.json; run `node tooling/check/domain-codes.mjs --write`",
    ],
  );
});

test("domain_codes.json must be sorted and free of duplicates", () => {
  const [unsorted] = check({
    "proto/sigo/rpc/v1/domain_codes.json": JSON.stringify({ codes: ["beta_error", "alpha_error"] }),
  });
  assert.match(unsorted, /sorted alphabetically/);
  const [duplicate] = check({
    "proto/sigo/rpc/v1/domain_codes.json": JSON.stringify({
      codes: ["alpha_error", "alpha_error"],
    }),
  });
  assert.match(duplicate, /duplicate domain code 'alpha_error'/);
});

test("generated TypeScript codes must match when present", () => {
  assert.deepEqual(
    check({
      "proto/sigo/rpc/v1/domain_codes.json": VALID_JSON,
      "crates/sigo-types/src/error/codes.rs": renderRustDomainCodes(["alpha_error", "beta_error"]),
      "packages/daemon-protocol/src/gen/domain-codes.ts":
        "export const DOMAIN_CODES = {} as const;\n",
    }),
    [
      "packages/daemon-protocol/src/gen/domain-codes.ts:1: out of sync with proto/sigo/rpc/v1/domain_codes.json; run `pnpm proto:gen`",
    ],
  );
});

import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, test } from "vitest";

import {
  CATALOG_JSON,
  checkConnectorCatalog,
  RUST_CATALOG,
  TS_CATALOG,
  writeConnectorCatalog,
} from "./connector-catalog.mjs";

const REPOSITORY = fileURLToPath(new URL("../..", import.meta.url));
const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A copy of the catalog and its generated files, with the data changed by `edit`. */
function workspace(edit = () => {}) {
  const root = mkdtempSync(join(tmpdir(), "sigo-connector-catalog-"));
  roots.push(root);
  for (const file of [CATALOG_JSON, RUST_CATALOG, TS_CATALOG]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(join(REPOSITORY, file), join(root, file));
  }
  const data = JSON.parse(readFileSync(join(root, CATALOG_JSON), "utf8"));
  edit(data.connectors);
  writeFileSync(join(root, CATALOG_JSON), JSON.stringify(data));
  return root;
}

test("the generated catalogs of the repository match the data file", () => {
  assert.deepEqual(checkConnectorCatalog(REPOSITORY), []);
});

test("a changed data file fails until both languages are generated again", () => {
  const root = workspace((connectors) => {
    connectors[0].name = "GitHub Enterprise";
  });
  assert.deepEqual(checkConnectorCatalog(root), [
    `${RUST_CATALOG}: differs from ${CATALOG_JSON}; run \`pnpm connectors:generate\``,
    `${TS_CATALOG}: differs from ${CATALOG_JSON}; run \`pnpm connectors:generate\``,
  ]);
  writeConnectorCatalog(root);
  assert.deepEqual(checkConnectorCatalog(root), []);
  assert.match(readFileSync(join(root, RUST_CATALOG), "utf8"), /"GitHub Enterprise"/);
  assert.match(readFileSync(join(root, TS_CATALOG), "utf8"), /"GitHub Enterprise"/);
});

test.each([
  ["a repeated id", (c) => c.push({ ...c[0] }), /repeated id "github"/],
  ["an address without TLS", (c) => (c[0].serverUrl = "http://example.com/mcp"), /serverUrl/],
  ["an unknown way to sign in", (c) => (c[0].signIn = ["password"]), /signIn/],
  ["no way to sign in", (c) => (c[0].signIn = []), /signIn/],
  ["a code without its addresses", (c) => delete c[0].deviceSignIn, /deviceSignIn/],
  ["a malformed id", (c) => (c[0].id = "Git Hub"), /lowercase id/],
  ["a client id that is empty", (c) => (c[0].deviceSignIn.clientId = ""), /deviceSignIn/],
  ["a client id with a line break", (c) => (c[0].deviceSignIn.clientId = "a\nb"), /deviceSignIn/],
  [
    "a client id that is too long",
    (c) => (c[0].deviceSignIn.clientId = "a".repeat(1025)),
    /deviceSignIn/,
  ],
  ["a client secret", (c) => (c[0].deviceSignIn.clientSecret = "x"), /deviceSignIn/],
  ["an unknown category", (c) => (c[0].category = "misc"), /category/],
  ["own writes without a reason", (c) => delete c[0].ownWriteBasis, /ownWriteBasis/],
  ["an empty list of secret reads", (c) => (c[0].secretReadTools = []), /secretReadTools/],
  ["secret reads without a reason", (c) => (c[0].secretReadTools = ["x"]), /secretReadBasis/],
  [
    "a tool that is a secret read and an own write",
    (c) => Object.assign(c[0], { secretReadTools: ["issue_write"], secretReadBasis: "x" }),
    /both secretReadTools and ownWriteTools/,
  ],
  ["an unknown field", (c) => (c[0].secret = "x"), /unknown field "secret"/],
])("refuses %s", (_name, edit, problem) => {
  const violations = checkConnectorCatalog(workspace(edit));
  assert.equal(violations.length, 1);
  assert.match(violations[0], problem);
});

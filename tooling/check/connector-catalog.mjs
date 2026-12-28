// Generates and verifies the Rust and TypeScript copies of the connector catalog (ADR-0110).
//
// Usage:
//   node tooling/check/connector-catalog.mjs --check  # verify (default, `pnpm connectors:check`)
//   node tooling/check/connector-catalog.mjs --write  # regenerate (`pnpm connectors:generate`)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const CATALOG_JSON = "contexts/connectors/catalog.json";
export const RUST_CATALOG = "crates/sigo-connectors/src/catalog/generated.rs";
export const TS_CATALOG = "contexts/connectors/src/contract/catalog.generated.ts";

/** Groups of the catalog that `Add` offers. */
const CATEGORIES = ["development", "monitoring", "planning", "knowledge", "infrastructure"];
const SIGN_IN_METHODS = ["oauth", "device_code", "token"];
const FIELDS = new Set([
  "id",
  "name",
  "description",
  "category",
  "mark",
  "serverUrl",
  "signIn",
  "deviceSignIn",
  "accessUrl",
  "ownWriteTools",
  "ownWriteBasis",
  "secretReadTools",
  "secretReadBasis",
  "account",
  "manageUrl",
]);

const isText = (value) => typeof value === "string" && value.trim() === value && value.length > 0;
const isTextList = (value) => Array.isArray(value) && value.every(isText);

const DEVICE_FIELDS = ["clientId", "codeUrl", "tokenUrl", "installationsUrl"];

/** What signing in with a code needs. A secret has no place here: the client id is public. */
function isDeviceSignIn(value) {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    Object.keys(value).every((key) => DEVICE_FIELDS.includes(key)) &&
    isClientId(value.clientId) &&
    isServerUrl(value.codeUrl) &&
    isServerUrl(value.tokenUrl) &&
    isServerUrl(value.installationsUrl)
  );
}

/** What `OAuthClientId` in `crates/sigo-types/src/id.rs` accepts, so that a bad one fails here. */
function isClientId(value) {
  return isText(value) && Buffer.byteLength(value) <= 1024 && !/\p{Cc}/u.test(value);
}

function isServerUrl(value) {
  if (!isText(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && url.username === "" && url.password === "";
}

function entryProblem(entry) {
  if (!entry || typeof entry !== "object") return "must be an object";
  const unknown = Object.keys(entry).find((key) => !FIELDS.has(key));
  if (unknown) return `has an unknown field "${unknown}"`;
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(entry.id ?? "")) return "needs a lowercase id";
  for (const field of ["name", "description", "mark"]) {
    if (!isText(entry[field])) return `needs the text field ${field}`;
  }
  if (!CATEGORIES.includes(entry.category))
    return `category must be one of ${CATEGORIES.join(", ")}`;
  if (!isServerUrl(entry.serverUrl)) return "serverUrl must be an https address";
  const { signIn } = entry;
  if (
    !isTextList(signIn) ||
    signIn.length === 0 ||
    signIn.some((method) => !SIGN_IN_METHODS.includes(method))
  ) {
    return `signIn must list some of ${SIGN_IN_METHODS.join(", ")}`;
  }
  if (
    signIn.includes("device_code")
      ? !isDeviceSignIn(entry.deviceSignIn)
      : entry.deviceSignIn !== undefined
  ) {
    return `needs deviceSignIn with only ${DEVICE_FIELDS.join(", ")} exactly when signIn has device_code`;
  }
  if (entry.accessUrl !== undefined && !isServerUrl(entry.accessUrl)) {
    return "accessUrl must be an https address";
  }
  if (!isTextList(entry.ownWriteTools)) return "ownWriteTools must list tool names";
  // These tools run without a question, so the entry says why each may.
  if (isText(entry.ownWriteBasis) !== entry.ownWriteTools.length > 0) {
    return "needs ownWriteBasis exactly when ownWriteTools names a tool";
  }
  const { secretReadTools } = entry;
  if (secretReadTools !== undefined && !(isTextList(secretReadTools) && secretReadTools.length)) {
    return "secretReadTools must list tool names, or be left out";
  }
  if (isText(entry.secretReadBasis) !== (secretReadTools !== undefined)) {
    return "needs secretReadBasis exactly when it has secretReadTools";
  }
  if (secretReadTools?.some((tool) => entry.ownWriteTools.includes(tool))) {
    return "names a tool in both secretReadTools and ownWriteTools";
  }
  if (entry.manageUrl !== undefined && !isServerUrl(entry.manageUrl)) {
    return "manageUrl must be an https address";
  }
  const { account } = entry;
  if (
    account !== undefined &&
    ![account.tool, account.idField, account.labelField].every((value) => isText(value))
  ) {
    return "account needs tool, idField and labelField";
  }
  return null;
}

export function readCatalog(root) {
  const { connectors } = JSON.parse(readFileSync(join(root, CATALOG_JSON), "utf8"));
  if (!Array.isArray(connectors)) return { violations: [`${CATALOG_JSON}: needs "connectors"`] };
  const violations = [];
  const ids = new Set();
  for (const [index, entry] of connectors.entries()) {
    const problem =
      entryProblem(entry) ?? (ids.has(entry.id) ? `has the repeated id "${entry.id}"` : null);
    if (problem) violations.push(`${CATALOG_JSON}: entry ${index + 1} ${problem}`);
    ids.add(entry?.id);
  }
  return { connectors, violations };
}

/** A Rust string literal. JSON escapes other than `\uXXXX` are the same in Rust. */
const rustText = (value) =>
  JSON.stringify(value).replaceAll(/\\u([0-9a-f]{4})/gi, (_all, hex) => `\\u{${hex}}`);

function rustTextList(name, values) {
  const oneLine = `        ${name}: &[${values.map((value) => rustText(value)).join(", ")}],`;
  if (oneLine.length <= 100) return [oneLine];
  return [
    `        ${name}: &[`,
    ...values.map((value) => `            ${rustText(value)},`),
    "        ],",
  ];
}

function renderRust(connectors) {
  const lines = [
    `// @generated from ${CATALOG_JSON} by tooling/check/connector-catalog.mjs.`,
    "// Do not edit by hand; run `pnpm connectors:generate`.",
    "",
    "use std::borrow::Cow;",
    "use std::sync::LazyLock;",
    "",
    "use sigo_types::id::{ConnectorId, OAuthClientId};",
    "",
    "use super::{AccountTool, CatalogEntry, DeviceSignIn};",
    "",
    "/// Every connector that ships with this release (ADR-0110).",
    "#[rustfmt::skip]",
    "pub(super) static CATALOG: LazyLock<Vec<CatalogEntry>> = LazyLock::new(|| vec![",
  ];
  for (const entry of connectors) {
    lines.push(
      "    CatalogEntry {",
      `        id: ConnectorId::from_static(${rustText(entry.id)}),`,
      `        name: ${rustText(entry.name)},`,
      `        description: ${rustText(entry.description)},`,
      `        category: ${rustText(entry.category)},`,
      `        mark: ${rustText(entry.mark)},`,
      `        server_url: Cow::Borrowed(${rustText(entry.serverUrl)}),`,
      ...rustTextList("sign_in", entry.signIn),
      ...rustTextList("own_write_tools", entry.ownWriteTools),
      ...rustTextList("secret_read_tools", entry.secretReadTools ?? []),
    );
    if (entry.deviceSignIn) {
      const { clientId, codeUrl, tokenUrl, installationsUrl } = entry.deviceSignIn;
      lines.push(
        "        device_sign_in: Some(DeviceSignIn {",
        `            client_id: OAuthClientId::from_static(${rustText(clientId)}),`,
        `            code_url: Cow::Borrowed(${rustText(codeUrl)}),`,
        `            token_url: Cow::Borrowed(${rustText(tokenUrl)}),`,
        `            installations_url: Cow::Borrowed(${rustText(installationsUrl)}),`,
        "        }),",
      );
    } else {
      lines.push("        device_sign_in: None,");
    }
    const access = entry.accessUrl ? `Some(Cow::Borrowed(${rustText(entry.accessUrl)}))` : "None";
    lines.push(`        access_url: ${access},`);
    if (entry.account) {
      const { tool, idField, labelField } = entry.account;
      lines.push(
        "        account: Some(AccountTool {",
        `            tool: ${rustText(tool)},`,
        `            id_field: ${rustText(idField)},`,
        `            label_field: ${rustText(labelField)},`,
        "        }),",
      );
    } else {
      lines.push("        account: None,");
    }
    const manage = entry.manageUrl ? `Some(${rustText(entry.manageUrl)})` : "None";
    lines.push(`        manage_url: ${manage},`);
    lines.push("    },");
  }
  lines.push("]);", "");
  return lines.join("\n");
}

function renderTypeScript(connectors) {
  // How the Host daemon signs in, learns the account, names the page to end a sign-in and decides
  // which reads ask is its own business, and each basis is for maintainers.
  const entries = connectors.map(
    ({
      account: _account,
      deviceSignIn: _device,
      manageUrl: _manageUrl,
      ownWriteBasis: _basis,
      secretReadBasis: _secretBasis,
      secretReadTools: _secretReads,
      ...entry
    }) => entry,
  );
  return [
    `// @generated from ${CATALOG_JSON} by tooling/check/connector-catalog.mjs.`,
    "// Do not edit by hand; run `pnpm connectors:generate`.",
    'import type { ConnectorCatalogEntry } from "./types.ts";',
    "",
    "/** Every connector that ships with this release (ADR-0110). */",
    `export const CONNECTOR_CATALOG: readonly ConnectorCatalogEntry[] = ${JSON.stringify(entries, null, 2)};`,
    "",
  ].join("\n");
}

const outputs = (connectors) => [
  [RUST_CATALOG, renderRust(connectors)],
  [TS_CATALOG, renderTypeScript(connectors)],
];

/** Problems of the data file, or the generated files that no longer match it. */
export function checkConnectorCatalog(root) {
  const { connectors, violations } = readCatalog(root);
  if (violations.length > 0) return violations;
  return outputs(connectors)
    .filter(
      ([file, expected]) =>
        !existsSync(join(root, file)) || readFileSync(join(root, file), "utf8") !== expected,
    )
    .map(([file]) => `${file}: differs from ${CATALOG_JSON}; run \`pnpm connectors:generate\``);
}

export function writeConnectorCatalog(root) {
  const { connectors, violations } = readCatalog(root);
  if (violations.length > 0) throw new Error(violations.join("\n"));
  for (const [file, content] of outputs(connectors)) writeFileSync(join(root, file), content);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  if (process.argv.includes("--write")) {
    writeConnectorCatalog(root);
  } else {
    const violations = checkConnectorCatalog(root);
    if (violations.length > 0) {
      console.error(violations.join("\n"));
      process.exitCode = 1;
    }
  }
}

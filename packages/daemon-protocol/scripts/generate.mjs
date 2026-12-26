// Runs `buf generate` and emits a companion TypeScript schema index that maps
// 64-bit integer fields marked `[jstype = JS_NUMBER]` to `number` (avoiding
// BigInt allocations on Hermes when decoded through `@sigo/daemon-protocol`).
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DOMAIN_CODES_JSON_REL = "proto/sigo/rpc/v1/domain_codes.json";
const DOMAIN_CODE_PATTERN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

function readDomainCodes(repoRootPath) {
  const raw = readFileSync(path.join(repoRootPath, DOMAIN_CODES_JSON_REL), "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.codes)) {
    throw new Error(`${DOMAIN_CODES_JSON_REL} must contain a top-level "codes" array.`);
  }
  const seen = new Set();
  for (const code of parsed.codes) {
    if (typeof code !== "string" || !DOMAIN_CODE_PATTERN.test(code)) {
      throw new Error(`Invalid domain code ${JSON.stringify(code)} in ${DOMAIN_CODES_JSON_REL}.`);
    }
    if (seen.has(code)) {
      throw new Error(`Duplicate domain code "${code}" in ${DOMAIN_CODES_JSON_REL}.`);
    }
    seen.add(code);
  }
  return parsed.codes;
}

function renderTsDomainCodes(codes) {
  const entries = codes.map((code) => `  ${code.toUpperCase()}: ${JSON.stringify(code)},`);
  return [
    "// @generated from proto/sigo/rpc/v1/domain_codes.json by packages/daemon-protocol/scripts/generate.mjs.",
    "// Do not edit by hand; run `pnpm proto:gen`.",
    "",
    "export const DOMAIN_CODES = {",
    ...entries,
    "} as const;",
    "",
    "export type DomainCode = (typeof DOMAIN_CODES)[keyof typeof DOMAIN_CODES];",
    "",
  ].join("\n");
}

const JS_NUMBER = 2;
const INT64_SCALARS = new Set([
  3, // INT64
  4, // UINT64
  6, // FIXED64
  16, // SFIXED64
  18, // SINT64
]);

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.dirname(scriptDir);
const repoRoot = path.resolve(packageDir, "../..");
const genDir = path.join(packageDir, "src/gen");

function resolveBufScript() {
  const requireFromRoot = createRequire(path.join(repoRoot, "package.json"));
  const pkgPath = requireFromRoot.resolve("@bufbuild/buf/package.json");
  return path.join(path.dirname(pkgPath), "bin", "buf");
}

function collectPbFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...collectPbFiles(full));
    else if (entry.isFile() && entry.name.endsWith("_pb.ts")) results.push(full);
  }
  return results.sort((a, b) => a.localeCompare(b));
}

function isJsNumberScalarField(field) {
  return (
    (field.fieldKind === "scalar" || (field.fieldKind === "list" && field.listKind === "scalar")) &&
    INT64_SCALARS.has(field.scalar) &&
    field.proto?.options?.jstype === JS_NUMBER
  );
}

/** The TypeScript type of a scalar, by its number in `google.protobuf.FieldDescriptorProto.Type`. */
function scalarType(scalar) {
  if (scalar === 8) return "boolean";
  if (scalar === 9) return "string";
  if (scalar === 12) return "Uint8Array";
  return INT64_SCALARS.has(scalar) ? "bigint" : "number";
}

function messageOverrides(message, affectedMessages) {
  const overrides = [];
  for (const oneof of message.oneofs) {
    const needsOverride = oneof.fields.some(
      (field) =>
        isJsNumberScalarField(field) ||
        (field.fieldKind === "message" &&
          field.message &&
          affectedMessages.has(field.message.typeName)),
    );
    if (!needsOverride) continue;
    const branches = oneof.fields.map((field) => {
      let valueType = "unknown";
      if (field.fieldKind === "message" && field.message) {
        valueType = field.message.name;
      } else if (isJsNumberScalarField(field)) {
        valueType = "number";
      } else if (field.fieldKind === "enum" && field.enum) {
        valueType = field.enum.name;
      } else if (field.fieldKind === "scalar") {
        valueType = scalarType(field.scalar);
      }
      return `{ readonly case: ${JSON.stringify(field.localName)}; readonly value: ${valueType} }`;
    });
    branches.push("{ readonly case: undefined; readonly value?: undefined }");
    overrides.push({
      name: oneof.localName,
      typeExpr: branches.join(" | "),
      optional: false,
    });
  }
  for (const field of message.fields) {
    if (field.oneof) continue;
    if (isJsNumberScalarField(field)) {
      const typeExpr = field.fieldKind === "list" ? "number[]" : "number";
      overrides.push({ name: field.localName, typeExpr, optional: false });
      continue;
    }
    if (
      field.fieldKind === "message" &&
      field.message &&
      affectedMessages.has(field.message.typeName)
    ) {
      overrides.push({
        name: field.localName,
        typeExpr: `${field.message.name} | undefined`,
        optional: true,
      });
      continue;
    }
    if (
      field.fieldKind === "list" &&
      field.listKind === "message" &&
      field.message &&
      affectedMessages.has(field.message.typeName)
    ) {
      overrides.push({
        name: field.localName,
        typeExpr: `${field.message.name}[]`,
        optional: false,
      });
    }
  }
  return overrides;
}

function enumsInMessage(message) {
  return [...message.nestedEnums, ...message.nestedMessages.flatMap(enumsInMessage)];
}

// protobuf-es joins enclosing message names with underscores, as in `Request_Choice`.
function generatedEnumName(enumeration) {
  const packageName = enumeration.file.proto.package;
  return enumeration.typeName.slice(packageName.length + 1).replaceAll(".", "_");
}

const binDir = path.join(repoRoot, "node_modules", ".bin");
const bufEnv = {
  ...process.env,
  PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
};
execFileSync(process.execPath, [resolveBufScript(), "generate"], {
  cwd: repoRoot,
  stdio: "inherit",
  env: bufEnv,
});
execFileSync(
  process.execPath,
  [resolveBufScript(), "generate", "--template", "buf.gen.desktop-bridge.yaml"],
  {
    cwd: repoRoot,
    stdio: "inherit",
    env: bufEnv,
  },
);

const pbFiles = collectPbFiles(genDir);
const files = [];
const allMessages = new Map();

for (const file of pbFiles) {
  const rel = path.relative(genDir, file).split(path.sep).join("/");
  const mod = await import(pathToFileURL(file).href);
  const descFile = Object.values(mod).find(
    (value) => value && typeof value === "object" && value.kind === "file",
  );
  if (!descFile) continue;
  const entry = { rel, descFile };
  files.push(entry);
  for (const message of descFile.messages) {
    allMessages.set(message.typeName, { message, rel });
  }
}

// Fixed-point propagation: any message containing a JS_NUMBER message field is also mapped.
const affected = new Set();
let changed = true;
while (changed) {
  changed = false;
  for (const [typeName, { message }] of allMessages) {
    if (affected.has(typeName)) continue;
    const hit = message.fields.some(
      (field) =>
        isJsNumberScalarField(field) || (field.message && affected.has(field.message.typeName)),
    );
    if (hit) {
      affected.add(typeName);
      changed = true;
    }
  }
}

const lines = [
  "// @generated by packages/daemon-protocol/scripts/generate.mjs — do not edit.",
  'import type { DescMessage, DescService } from "@bufbuild/protobuf";',
  'import type { ProtoMessageSchema, ProtoMethodSpec } from "../schema-types.ts";',
];

const body = [];

for (const { rel, descFile } of files) {
  const importPath = `./${rel}`;
  const valueImports = [];
  const typeImports = [];

  const enumNames = [...descFile.enums, ...descFile.messages.flatMap(enumsInMessage)].map(
    generatedEnumName,
  );
  for (const enumName of enumNames) {
    valueImports.push(enumName, `${enumName}Schema`);
  }
  for (const message of descFile.messages) {
    valueImports.push(`${message.name}Schema as Raw${message.name}Schema`);
    typeImports.push(`${message.name} as Raw${message.name}`);
  }
  for (const service of descFile.services) {
    valueImports.push(`${service.name} as Raw${service.name}`);
  }

  if (valueImports.length > 0) {
    lines.push(`import { ${valueImports.join(", ")} } from "${importPath}";`);
  }
  if (typeImports.length > 0) {
    lines.push(`import type { ${typeImports.join(", ")} } from "${importPath}";`);
  }

  for (const enumName of enumNames) {
    body.push(`export { ${enumName}, ${enumName}Schema };`);
  }

  for (const message of descFile.messages) {
    const overrides = messageOverrides(message, affected);
    if (overrides.length === 0) {
      body.push(`export type ${message.name} = Raw${message.name};`);
    } else {
      const omitKeys = overrides.map((item) => JSON.stringify(item.name)).join(" | ");
      const fields = overrides
        .map((item) => `  ${item.name}${item.optional ? "?" : ""}: ${item.typeExpr};`)
        .join("\n");
      body.push(
        `export type ${message.name} = Omit<Raw${message.name}, ${omitKeys}> & {\n${fields}\n};`,
      );
    }
    body.push(
      [
        `export const ${message.name}Schema: ProtoMessageSchema<${message.name}> = {`,
        `  desc: Raw${message.name}Schema as DescMessage,`,
        `};`,
      ].join("\n"),
    );
  }

  for (const service of descFile.services) {
    const methodTypes = service.methods.map((method) => {
      const inputName = method.input.name;
      const outputName = method.output.name;
      return `    readonly ${method.localName}: ProtoMethodSpec<${inputName}, ${outputName}, "${method.methodKind}">;`;
    });
    const methodValues = service.methods.map((method) => {
      const inputName = method.input.name;
      const outputName = method.output.name;
      return [
        `    ${method.localName}: {`,
        `      methodKind: "${method.methodKind}",`,
        `      path: "/${service.typeName}/${method.name}",`,
        `      input: ${inputName}Schema,`,
        `      output: ${outputName}Schema,`,
        `    },`,
      ].join("\n");
    });
    body.push(
      [
        `export const ${service.name}: {`,
        `  readonly desc: DescService;`,
        `  readonly typeName: "${service.typeName}";`,
        `  readonly method: {`,
        ...methodTypes,
        `  };`,
        `} = {`,
        `  desc: Raw${service.name},`,
        `  typeName: "${service.typeName}",`,
        `  method: {`,
        ...methodValues,
        `  },`,
        `};`,
      ].join("\n"),
    );
  }
}

const outPath = path.join(genDir, "index.ts");
writeFileSync(outPath, `${lines.join("\n")}\n\n${body.join("\n\n")}\n`, "utf8");

writeFileSync(
  path.join(genDir, "domain-codes.ts"),
  renderTsDomainCodes(readDomainCodes(repoRoot)),
  "utf8",
);

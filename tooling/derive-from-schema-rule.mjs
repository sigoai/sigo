// sigo/derive-from-schema (SIGO-560): forbid hand-written string literal union type aliases in apps/
// and non-contract contexts/ files when the literal set equals or is a subset of an exported
// @sigo/*/contract z.enum schema. Unit tests live in tooling/tests/derive-from-schema-rule.test.mjs.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const CHECKED_SCOPE = /^(?:apps|contexts)\/.*\.(?:ts|tsx|mts|cts)$/;
const DECLARATION_FILE = /\.d\.(?:ts|mts|cts)$/;
const CONTRACT_FILE = /^contexts\/[^/]+\/src\/(?:contract\.ts|contract\/|[^/]+-contract\.ts$)/;

function repoPath(cwd, filename) {
  return relative(cwd, filename).split(sep).join("/");
}

/** Whether `filename` is checked by `sigo/derive-from-schema` (apps and non-contract contexts code). */
export function deriveFromSchemaScope(cwd, filename) {
  const path = repoPath(cwd, filename);
  if (!CHECKED_SCOPE.test(path) || DECLARATION_FILE.test(path)) return false;
  return !CONTRACT_FILE.test(path);
}

/** Strip JS/TS comments while preserving quoted strings and template literals. */
function stripComments(source) {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      out += ch;
      i++;
      while (i < source.length) {
        const cur = source[i];
        out += cur;
        i++;
        if (cur === "\\" && i < source.length) {
          out += source[i];
          i++;
          continue;
        }
        if (cur === quote) break;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Skip past a string literal starting at `index`; returns the index after the closing quote. */
function skipString(source, index) {
  const quote = source[index];
  let i = index + 1;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source[i] === quote) return i + 1;
    i++;
  }
  return source.length;
}

/** Find the closing delimiter index matching `openChar` at `openIndex` in comment-stripped source. */
function findMatchingDelimiter(source, openIndex, openChar, closeChar) {
  let depth = 0;
  let i = openIndex;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipString(source, i);
      continue;
    }
    if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

/** Scan forward from `startIndex` (after a const binding name) to find the top-level `=` initializer. */
function findInitializerEquals(source, startIndex) {
  let angle = 0;
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  let i = startIndex;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipString(source, i);
      continue;
    }
    if (ch === "<") angle++;
    else if (ch === ">") angle = Math.max(0, angle - 1);
    else if (ch === "{") brace++;
    else if (ch === "}") brace = Math.max(0, brace - 1);
    else if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (
      ch === "=" &&
      source[i + 1] !== ">" &&
      angle === 0 &&
      brace === 0 &&
      paren === 0 &&
      bracket === 0
    ) {
      return i;
    } else if (ch === ";" && angle === 0 && brace === 0 && paren === 0 && bracket === 0) {
      return -1;
    }
    i++;
  }
  return -1;
}

/** Parse a bracketed string literal array like `["a", "b"]`; returns null if any element is not a string literal. */
function parseStringArrayLiteral(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
  const inner = trimmed.slice(1, -1);
  const values = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /[\s,]/.test(inner[i])) i++;
    if (i >= inner.length) break;
    const quote = inner[i];
    if (quote !== '"' && quote !== "'") return null;
    i++;
    let value = "";
    let closed = false;
    while (i < inner.length) {
      const ch = inner[i];
      if (ch === "\\" && i + 1 < inner.length) {
        value += inner[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) {
        closed = true;
        i++;
        break;
      }
      value += ch;
      i++;
    }
    if (!closed) return null;
    values.push(value);
    while (i < inner.length && /\s/.test(inner[i])) i++;
    if (i < inner.length && inner[i] !== ",") return null;
  }
  return values.length > 0 ? values : null;
}

/** Extract the first top-level argument from a call argument list (handles trailing commas and extra args). */
function firstCallArgument(argsText) {
  let bracket = 0;
  let brace = 0;
  let paren = 0;
  for (let i = 0; i < argsText.length; i++) {
    const ch = argsText[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipString(argsText, i) - 1;
      continue;
    }
    if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === "{") brace++;
    else if (ch === "}") brace = Math.max(0, brace - 1);
    else if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "," && bracket === 0 && brace === 0 && paren === 0) {
      return argsText.slice(0, i).trim();
    }
  }
  return argsText.trim();
}

/** Parse specifier list inside `{ a, b as c, type Ignored }` into `{ imported, local }` pairs (skipping `type`). */
function parseNamedSpecifiers(listText) {
  const specs = [];
  for (const raw of listText.split(",")) {
    const item = raw.trim();
    if (!item || /^type\s+/.test(item)) continue;
    const match = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(item);
    if (!match) continue;
    specs.push({ imported: match[1], local: match[2] ?? match[1] });
  }
  return specs;
}

function resolveRelativeTs(fromFile, specifier) {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return null;
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [base];
  if (base.endsWith(".js")) candidates.push(`${base.slice(0, -3)}.ts`);
  if (!base.endsWith(".ts")) {
    candidates.push(`${base}.ts`, join(base, "index.ts"));
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function parseModuleFacts(filePath, factsCache) {
  if (factsCache.has(filePath)) return factsCache.get(filePath);
  const clean = stripComments(readFileSync(filePath, "utf8"));
  const constArrays = new Map();
  const enumDecls = new Map();
  const directExports = new Set();
  const localNamedExports = [];
  const reExportsNamed = [];
  const reExportsStar = [];
  const namedImports = new Map();

  // Named relative imports: `import { A, B as C } from "./..."`
  const importRe = /(?:^|[\n;])\s*import\s+(?!type\b)\{([^}]*)\}\s+from\s+["']([^"']+)["']/g;
  let m;
  while ((m = importRe.exec(clean)) !== null) {
    const target = resolveRelativeTs(filePath, m[2]);
    if (!target) continue;
    for (const spec of parseNamedSpecifiers(m[1])) {
      namedImports.set(spec.local, { filePath: target, exportedName: spec.imported });
    }
  }

  // Re-exports: `export * from "./..."` and `export { a, b as c } from "./..."` and local `export { a, b as c }`
  const exportStarRe = /(?:^|[\n;])\s*export\s+\*\s+from\s+["']([^"']+)["']/g;
  while ((m = exportStarRe.exec(clean)) !== null) {
    const target = resolveRelativeTs(filePath, m[1]);
    if (target) reExportsStar.push(target);
  }

  const exportNamedRe =
    /(?:^|[\n;])\s*export\s+(?!type\b)\{([^}]*)\}(?:\s+from\s+["']([^"']+)["'])?/g;
  while ((m = exportNamedRe.exec(clean)) !== null) {
    const specs = parseNamedSpecifiers(m[1]);
    if (m[2]) {
      const target = resolveRelativeTs(filePath, m[2]);
      if (target) reExportsNamed.push({ filePath: target, specs });
    } else {
      localNamedExports.push(...specs);
    }
  }

  // Top-level const declarations (array literals and z.enum calls).
  const constRe = /(?:^|\n)[ \t]*(export\s+)?const\s+([A-Za-z_$][\w$]*)/g;
  while ((m = constRe.exec(clean)) !== null) {
    const isExported = Boolean(m[1]);
    const name = m[2];
    const eqIndex = findInitializerEquals(clean, constRe.lastIndex);
    if (eqIndex === -1) continue;
    let rhsStart = eqIndex + 1;
    while (rhsStart < clean.length && /\s/.test(clean[rhsStart])) rhsStart++;

    if (clean[rhsStart] === "[") {
      const closeBracket = findMatchingDelimiter(clean, rhsStart, "[", "]");
      if (closeBracket === -1) continue;
      const values = parseStringArrayLiteral(clean.slice(rhsStart, closeBracket + 1));
      if (values) {
        constArrays.set(name, values);
        if (isExported) directExports.add(name);
      }
      continue;
    }

    if (clean.startsWith("z.enum(", rhsStart)) {
      const openParen = rhsStart + "z.enum".length;
      const closeParen = findMatchingDelimiter(clean, openParen, "(", ")");
      if (closeParen === -1) continue;
      const arg = firstCallArgument(clean.slice(openParen + 1, closeParen));
      enumDecls.set(name, arg);
      if (isExported) directExports.add(name);
    }
  }

  const facts = {
    constArrays,
    enumDecls,
    directExports,
    localNamedExports,
    reExportsNamed,
    reExportsStar,
    namedImports,
  };
  factsCache.set(filePath, facts);
  return facts;
}

function resolveExportedConstArray(filePath, exportName, factsCache, visited = new Set()) {
  const visitKey = `${filePath}::${exportName}`;
  if (visited.has(visitKey)) return null;
  visited.add(visitKey);

  const facts = parseModuleFacts(filePath, factsCache);
  if (facts.directExports.has(exportName) && facts.constArrays.has(exportName)) {
    return facts.constArrays.get(exportName);
  }
  for (const spec of facts.localNamedExports) {
    if (spec.local === exportName && facts.constArrays.has(spec.imported)) {
      return facts.constArrays.get(spec.imported);
    }
  }
  for (const reExport of facts.reExportsNamed) {
    for (const spec of reExport.specs) {
      if (spec.local === exportName) {
        const found = resolveExportedConstArray(
          reExport.filePath,
          spec.imported,
          factsCache,
          visited,
        );
        if (found) return found;
      }
    }
  }
  for (const target of facts.reExportsStar) {
    const found = resolveExportedConstArray(target, exportName, factsCache, visited);
    if (found) return found;
  }
  return null;
}

function resolveEnumValues(filePath, arg, factsCache) {
  if (arg.startsWith("[")) {
    return parseStringArrayLiteral(arg);
  }
  const identMatch = /^([A-Za-z_$][\w$]*)$/.exec(arg);
  if (!identMatch) return null;
  const ident = identMatch[1];
  const facts = parseModuleFacts(filePath, factsCache);
  if (facts.constArrays.has(ident)) return facts.constArrays.get(ident);
  const imported = facts.namedImports.get(ident);
  if (imported) {
    return resolveExportedConstArray(imported.filePath, imported.exportedName, factsCache);
  }
  return null;
}

function collectExportedEnumsFromModule(filePath, factsCache, moduleCache, visiting = new Set()) {
  if (moduleCache.has(filePath)) return moduleCache.get(filePath);
  if (visiting.has(filePath)) return new Map();
  visiting.add(filePath);

  const facts = parseModuleFacts(filePath, factsCache);
  const exported = new Map();

  for (const [name, arg] of facts.enumDecls.entries()) {
    if (!facts.directExports.has(name)) continue;
    const values = resolveEnumValues(filePath, arg, factsCache);
    if (!values) continue;
    const set = new Set(values);
    if (set.size >= 2) exported.set(name, set);
  }

  for (const spec of facts.localNamedExports) {
    const arg = facts.enumDecls.get(spec.imported);
    if (arg === undefined) continue;
    const values = resolveEnumValues(filePath, arg, factsCache);
    if (!values) continue;
    const set = new Set(values);
    if (set.size >= 2) exported.set(spec.local, set);
  }

  for (const reExport of facts.reExportsNamed) {
    const targetExports = collectExportedEnumsFromModule(
      reExport.filePath,
      factsCache,
      moduleCache,
      visiting,
    );
    for (const spec of reExport.specs) {
      const set = targetExports.get(spec.imported);
      if (set) exported.set(spec.local, set);
    }
  }

  for (const target of facts.reExportsStar) {
    const targetExports = collectExportedEnumsFromModule(target, factsCache, moduleCache, visiting);
    for (const [name, set] of targetExports.entries()) {
      exported.set(name, set);
    }
  }

  visiting.delete(filePath);
  moduleCache.set(filePath, exported);
  return exported;
}

function readPackageName(contextDir, fallbackName) {
  const manifestPath = join(contextDir, "package.json");
  if (!existsSync(manifestPath)) return `@sigo/${fallbackName}`;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    return typeof manifest?.name === "string" ? manifest.name : `@sigo/${fallbackName}`;
  } catch {
    // Ignore malformed or unreadable manifests and fall back to the directory name.
    return `@sigo/${fallbackName}`;
  }
}

const contractEnumCache = new Map();

/** Collect exported `z.enum` option sets from all `contexts/*` contract entrypoints under `cwd`. */
export function collectContractEnums(cwd) {
  if (contractEnumCache.has(cwd)) return contractEnumCache.get(cwd);
  const contextsDir = resolve(cwd, "contexts");
  const schemas = [];
  if (existsSync(contextsDir)) {
    const factsCache = new Map();
    const moduleCache = new Map();
    for (const entry of readdirSync(contextsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const contextDir = join(contextsDir, entry.name);
      const entryFile = join(contextDir, "src", "contract.ts");
      if (!existsSync(entryFile)) continue;
      const pkgName = readPackageName(contextDir, entry.name);
      const contractSpecifier = `${pkgName}/contract`;
      const exported = collectExportedEnumsFromModule(entryFile, factsCache, moduleCache);
      for (const [schemaName, values] of exported.entries()) {
        schemas.push({ schemaName, contractSpecifier, values });
      }
    }
  }
  schemas.sort(
    (a, b) =>
      a.values.size - b.values.size ||
      a.contractSpecifier.localeCompare(b.contractSpecifier) ||
      a.schemaName.localeCompare(b.schemaName),
  );
  contractEnumCache.set(cwd, schemas);
  return schemas;
}

function extractStringLiteralUnion(typeNode) {
  if (typeNode?.type !== "TSUnionType" || !Array.isArray(typeNode.types)) return null;
  if (typeNode.types.length < 2) return null;
  const values = new Set();
  for (const member of typeNode.types) {
    if (
      member?.type !== "TSLiteralType" ||
      member.literal?.type !== "Literal" ||
      typeof member.literal.value !== "string"
    ) {
      return null;
    }
    values.add(member.literal.value);
  }
  return values.size >= 2 ? values : null;
}

function isSubset(subset, superset) {
  if (subset.size > superset.size) return false;
  for (const value of subset) {
    if (!superset.has(value)) return false;
  }
  return true;
}

function findMatchingContractEnum(literals, contractEnums) {
  let subsetMatch = null;
  for (const schema of contractEnums) {
    if (!isSubset(literals, schema.values)) continue;
    if (literals.size === schema.values.size) {
      return { kind: "exact", schema };
    }
    if (subsetMatch === null) {
      subsetMatch = { kind: "subset", schema };
    }
  }
  return subsetMatch;
}

export const deriveFromSchemaRule = {
  meta: {
    schema: [],
    messages: {
      exact:
        "Type `{{typeName}}` duplicates `{{schemaName}}` from `{{contract}}`; derive it with `z.infer<typeof {{schemaName}}>` (or import the exported type).",
      subset:
        "Type `{{typeName}}` is a subset of `{{schemaName}}` from `{{contract}}`; derive it with `Extract` or `Exclude` from the schema type.",
    },
  },
  create(context) {
    if (!deriveFromSchemaScope(context.cwd, context.filename)) return {};
    const contractEnums = collectContractEnums(context.cwd);
    if (contractEnums.length === 0) return {};
    return {
      TSTypeAliasDeclaration(node) {
        const literals = extractStringLiteralUnion(node.typeAnnotation);
        if (literals === null) return;
        const match = findMatchingContractEnum(literals, contractEnums);
        if (match === null) return;
        context.report({
          node,
          messageId: match.kind,
          data: {
            typeName: node.id?.name ?? "type",
            schemaName: match.schema.schemaName,
            contract: match.schema.contractSpecifier,
          },
        });
      },
    };
  },
};

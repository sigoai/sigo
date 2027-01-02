// Classifies the differences between two exported Workspace sync contracts (ADR-0090).
//
// Only differences known to be compatible are additive; anything unrecognized is breaking, so a new
// JSON Schema keyword fails closed. `outgoing` shapes are written by the Service and read by clients
// that may be older; `incoming` shapes are written by those clients and read by the Service.

const ANNOTATIONS = new Set(["$schema", "title", "description", "default", "examples"]);
const STRUCTURE = new Set([
  "type",
  "anyOf",
  "oneOf",
  "enum",
  "const",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "prefixItems",
]);
/** Bounds where a larger value accepts less. The remaining bounds accept more when raised. */
const LOWER_BOUNDS = new Set(["minLength", "minimum", "exclusiveMinimum", "minItems"]);
const UPPER_BOUNDS = new Set(["maxLength", "maximum", "exclusiveMaximum", "maxItems"]);

const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
const isSchema = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** Recursively orders object keys so exports are stable whatever order schemas declare fields in. */
export function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isSchema(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort((a, b) => (a < b ? -1 : Number(a > b)))
      .map((key) => [key, sortKeys(value[key])]),
  );
}

/**
 * @returns {{ breaking: string[], additive: string[] }} one line per difference, prefixed by its path
 */
export function diffSyncContracts(base, next) {
  const report = { breaking: [], additive: [] };
  diffEntries(base.events, next.events, "events", report, (a, b, path) =>
    diffSchema(a, b, path, "outgoing", report),
  );
  diffEntries(base.collections, next.collections, "collections", report, (a, b, path) =>
    diffSchema(a, b, path, "outgoing", report),
  );
  diffEntries(base.queries ?? {}, next.queries ?? {}, "queries", report, (a, b, path) =>
    diffSchema(a, b, path, "outgoing", report),
  );
  for (const section of ["mutations", "rpc"]) {
    diffEntries(base[section], next[section], section, report, (a, b, path) => {
      // Released clients let a Guest write offline what this once allowed.
      if (a.minimumRole === "guest" && b.minimumRole !== "guest")
        report.breaking.push(`${path}: no longer open to Guests`);
      if (a.minimumRole !== "guest" && b.minimumRole === "guest")
        report.additive.push(`${path}: opened to Guests`);
      diffSchema(a.input, b.input, `${path}.input`, "incoming", report);
      if (a.attribution || b.attribution)
        diffSchema(
          a.attribution ?? { type: "object" },
          b.attribution ?? { not: {} },
          `${path}.attribution`,
          "incoming",
          report,
        );
      diffSchema(a.result, b.result, `${path}.result`, "outgoing", report);
    });
  }
  return report;
}

function diffEntries(base, next, path, report, compare) {
  for (const key of Object.keys(base)) {
    if (!Object.hasOwn(next, key)) report.breaking.push(`${path}.${key}: removed`);
    else compare(base[key], next[key], `${path}.${key}`);
  }
  for (const key of Object.keys(next)) {
    if (!Object.hasOwn(base, key)) report.additive.push(`${path}.${key}: added`);
  }
}

/** Splits a union, nullable or multi-type schema into the branches a value may match. */
function branchesOf(schema) {
  const union = schema.anyOf ?? schema.oneOf;
  if (union) return union.flatMap(branchesOf);
  if (Array.isArray(schema.type)) return schema.type.map((type) => ({ ...schema, type }));
  return [schema];
}

/**
 * Names a branch by its required literal fields (`kind=create`), falling back to its type. An optional
 * literal is a flag that values may leave out, so it tells no branches apart.
 */
function branchName(branch) {
  const required = new Set(branch.required ?? []);
  const literals = Object.entries(branch.properties ?? {})
    .filter(([key, field]) => required.has(key) && isSchema(field) && Object.hasOwn(field, "const"))
    .map(([key, field]) => `${key}=${JSON.stringify(field.const)}`);
  if (literals.length > 0) return literals.join(",");
  return String(branch.type ?? "any");
}

function namedBranches(schema) {
  const named = new Map();
  for (const branch of branchesOf(schema)) {
    const name = branchName(branch);
    let key = name;
    for (let copy = 2; named.has(key); copy += 1) key = `${name}#${copy}`;
    named.set(key, branch);
  }
  return named;
}

function diffSchema(base, next, path, direction, report) {
  if (same(base, next)) return;
  const before = namedBranches(base);
  const after = namedBranches(next);
  const widened = direction === "incoming" ? report.additive : report.breaking;
  for (const [name, branch] of before) {
    const replacement = after.get(name);
    if (!replacement) report.breaking.push(`${path}: no longer accepts ${name}`);
    else diffBranch(branch, replacement, path, direction, report);
  }
  for (const name of after.keys()) {
    if (!before.has(name)) widened.push(`${path}: now allows ${name}`);
  }
}

function diffBranch(base, next, path, direction, report) {
  if (same(base, next)) return;
  const widened = direction === "incoming" ? report.additive : report.breaking;
  diffValues(base, next, path, widened, report);
  if (base.type === "object" && next.type === "object") {
    diffObject(base, next, path, direction, report);
  }
  if (base.items || next.items) {
    if (isSchema(base.items) && isSchema(next.items))
      diffSchema(base.items, next.items, `${path}[]`, direction, report);
    else if (!same(base.items, next.items)) report.breaking.push(`${path}: array items changed`);
  }
  if (base.prefixItems || next.prefixItems) {
    const [before, after] = [base.prefixItems ?? [], next.prefixItems ?? []];
    if (before.length !== after.length) report.breaking.push(`${path}: tuple length changed`);
    else
      before.forEach((item, index) =>
        diffSchema(item, after[index], `${path}[${index}]`, direction, report),
      );
  }
  diffKeywords(base, next, path, widened, report);
}

function allowedValues(schema) {
  return Object.hasOwn(schema, "const") ? [schema.const] : schema.enum;
}

function diffValues(base, next, path, widened, report) {
  const [before, after] = [allowedValues(base), allowedValues(next)];
  if (!before && !after) return;
  if (!before) {
    report.breaking.push(`${path}: restricted to ${JSON.stringify(after)}`);
    return;
  }
  if (!after) {
    widened.push(`${path}: no longer restricted to ${JSON.stringify(before)}`);
    return;
  }
  for (const value of before)
    if (!after.includes(value)) report.breaking.push(`${path}: removed ${JSON.stringify(value)}`);
  for (const value of after)
    if (!before.includes(value)) widened.push(`${path}: added ${JSON.stringify(value)}`);
}

function diffObject(base, next, path, direction, report) {
  const widened = direction === "incoming" ? report.additive : report.breaking;
  const [before, after] = [base.properties ?? {}, next.properties ?? {}];
  const [wasRequired, isRequired] = [new Set(base.required), new Set(next.required)];
  for (const [key, field] of Object.entries(before)) {
    const at = `${path}.${key}`;
    if (!Object.hasOwn(after, key)) {
      report.breaking.push(`${at}: field removed`);
      continue;
    }
    if (!wasRequired.has(key) && isRequired.has(key))
      report.breaking.push(`${at}: optional field became required`);
    if (wasRequired.has(key) && !isRequired.has(key))
      widened.push(`${at}: required field became optional`);
    diffSchema(field, after[key], at, direction, report);
  }
  // Older clients strip unknown fields unless their row schema was closed.
  const rejectsUnknown = direction === "outgoing" && base.additionalProperties === false;
  for (const key of Object.keys(after)) {
    if (Object.hasOwn(before, key)) continue;
    const at = `${path}.${key}`;
    if (isRequired.has(key)) report.breaking.push(`${at}: required field added`);
    else if (rejectsUnknown)
      report.breaking.push(`${at}: field added to an object that rejects unknown fields`);
    else report.additive.push(`${at}: optional field added`);
  }
  const [open, nextOpen] = [base.additionalProperties, next.additionalProperties];
  if (same(open ?? true, nextOpen ?? true)) return;
  if (isSchema(open) && isSchema(nextOpen))
    diffSchema(open, nextOpen, `${path}.*`, direction, report);
  else if (open === false && nextOpen === undefined)
    report.additive.push(`${path}: unknown fields are now ignored`);
  else report.breaking.push(`${path}: unknown fields are handled differently`);
}

function diffKeywords(base, next, path, widened, report) {
  for (const key of new Set([...Object.keys(base), ...Object.keys(next)])) {
    if (ANNOTATIONS.has(key) || STRUCTURE.has(key) || same(base[key], next[key])) continue;
    const [before, after] = [base[key], next[key]];
    const line = `${path}: ${key} changed from ${JSON.stringify(before)} to ${JSON.stringify(after)}`;
    const looser =
      after === undefined ||
      (before !== undefined &&
        ((LOWER_BOUNDS.has(key) && after < before) || (UPPER_BOUNDS.has(key) && after > before)));
    (looser ? widened : report.breaking).push(line);
  }
}

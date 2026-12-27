import { revealHiddenCharacters, type McpFrozenManifest, type McpFrozenTool } from "../contract.ts";

// The tools of a server that was added by URL, as its owner reads them before a Bot may use them.

/** A text of a tool. The fields of an approval card have the same shape. */
export interface ToolField {
  readonly label: string;
  readonly value: string;
}

/** One tool in a review. */
export interface ReviewedTool {
  readonly name: string;
  /** Its text in the words of the server. A long one is cut until it is opened (rule A8). */
  readonly fields: readonly ToolField[];
  /** What it takes, by name. */
  readonly takes?: string | undefined;
}

export interface ReviewedTools {
  readonly changed: readonly ReviewedTool[];
  readonly added: readonly ReviewedTool[];
  readonly removed: readonly ReviewedTool[];
  /** Tools that are as they were allowed. */
  readonly same: number;
}

/** The label of what a tool takes, among its other texts. */
export const TAKES = "takes";

/** Every text of a tool that its owner reads. */
export function textsOf({ fields, takes }: ReviewedTool): readonly ToolField[] {
  return takes === undefined ? fields : [...fields, { label: TAKES, value: `Takes ${takes}` }];
}

interface ToolText {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

/** Every tool of a server that nobody has reviewed yet. */
export function reviewAll(manifest: McpFrozenManifest): readonly ReviewedTool[] {
  return manifest.tools.flatMap((tool) => {
    const live = liveOf(tool);
    return live ? [reviewTool(live)] : [];
  });
}

/** A tool with everything that a Bot reads of it. */
export function reviewTool(tool: ToolText): ReviewedTool {
  return {
    name: revealHiddenCharacters(tool.name),
    fields: [
      { label: "", value: describe(tool.description) },
      ...(isPlain(tool.inputSchema) ? [] : [{ label: "Input", value: printed(tool.inputSchema) }]),
    ],
    takes: takesOf(tool.inputSchema),
  };
}

/** What differs between the tools that were allowed and the ones that the server has now. */
export function reviewChange(manifest: McpFrozenManifest): ReviewedTools {
  const changed: ReviewedTool[] = [];
  const added: ReviewedTool[] = [];
  const removed: ReviewedTool[] = [];
  for (const tool of manifest.tools) {
    if (!tool.drifted) continue;
    const live = liveOf(tool);
    if (!live) removed.push({ name: revealHiddenCharacters(tool.name), fields: [] });
    else if (tool.driftKind === "added") added.push(reviewTool(live));
    else changed.push(reviewChanged(tool, live) ?? reviewTool(live));
  }
  return {
    changed,
    added,
    removed,
    same: manifest.tools.length - changed.length - added.length - removed.length,
  };
}

function liveOf(tool: McpFrozenTool): ToolText | undefined {
  const { name, liveDescription: description, liveInputSchema: inputSchema } = tool;
  if (tool.driftKind === "removed" || description === undefined || inputSchema === undefined)
    return undefined;
  return { name, description, inputSchema };
}

/** Undefined when nothing that was stored differs, so that the whole tool is shown instead. */
function reviewChanged(tool: McpFrozenTool, live: ToolText): ReviewedTool | undefined {
  const [before, now] = [takesOf(tool.inputSchema), takesOf(live.inputSchema)];
  const pairs: ToolField[] = [];
  if (tool.description !== live.description)
    pairs.push(
      { label: "Before", value: describe(tool.description) },
      { label: "Now", value: describe(live.description) },
    );
  if (tool.schemaHash !== tool.liveSchemaHash) {
    // The names can be the same while something else about the input is not.
    const named = before !== now && isPlain(live.inputSchema);
    pairs.push(
      { label: "Took", value: named ? (before ?? "Nothing") : printed(tool.inputSchema) },
      { label: "Takes", value: named ? (now ?? "Nothing") : printed(live.inputSchema) },
    );
    return { name: revealHiddenCharacters(live.name), fields: pairs };
  }
  if (pairs.length === 0) return undefined;
  return { name: revealHiddenCharacters(live.name), fields: pairs, takes: now };
}

function describe(description: string): string {
  return revealHiddenCharacters(description).trim() || "The server says nothing about it.";
}

function printed(schema: Record<string, unknown>): string {
  return revealHiddenCharacters(JSON.stringify(schema, null, 2));
}

/**
 * The names of what a tool takes, with the values that it names. A Bot reads names and values as
 * the server wrote them, so none is left out.
 */
function takesOf(schema: Record<string, unknown>): string | undefined {
  const names = namesIn(schema);
  return names.length > 0 ? revealHiddenCharacters([...new Set(names)].join(", ")) : undefined;
}

function namesIn(node: unknown, path = ""): string[] {
  if (Array.isArray(node)) return node.flatMap((item) => namesIn(item, path));
  if (!isRecord(node)) return [];
  return Object.entries(node).flatMap(([keyword, value]) => {
    if (keyword === "properties" && isRecord(value))
      return Object.entries(value).flatMap(([name, child]) => {
        const at = path ? `${path}.${name}` : name;
        const values = valuesOf(child).join(" or ");
        return [values ? `${at} (${values})` : at].concat(namesIn(child, at));
      });
    return namesIn(value, path);
  });
}

/**
 * Keywords that the Host daemon drops before a Bot reads the schema, by name and by how they begin.
 * `packages/golden-vectors/vectors/connectors/schema-prose.json` keeps both sides the same: one that
 * is only here would hide text from the owner that a Bot reads.
 */
export const DROPPED: ReadonlySet<string> = new Set([
  "title",
  "description",
  "markdownDescription",
  "$comment",
  "examples",
  "default",
]);
export const DROPPED_PREFIX = "x-";
const TYPES = new Set(["string", "number", "integer", "boolean", "array", "object", "null"]);
/** Keywords that hold numbers, values or other schemas, and no text of their own. */
const STRUCTURE = new Set([
  "items",
  "prefixItems",
  "enum",
  "const",
  "anyOf",
  "oneOf",
  "allOf",
  "additionalProperties",
  "uniqueItems",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "nullable",
]);

/**
 * Whether the names and values of `takesOf` are all the words that a Bot reads of the schema. Where
 * a server puts text anywhere else, the owner sees the schema itself.
 */
function isPlain(node: unknown): boolean {
  if (Array.isArray(node)) return node.every(isPlain);
  if (!isRecord(node)) return true;
  return Object.entries(node).every(([keyword, value]) => {
    if (DROPPED.has(keyword) || keyword.startsWith(DROPPED_PREFIX)) return true;
    if (keyword === "properties") return isRecord(value) && Object.values(value).every(isPlain);
    if (keyword === "type") return [value].flat().every((type) => TYPES.has(String(type)));
    if (keyword === "required") {
      const named = node.properties;
      return (
        Array.isArray(value) &&
        value.every((name) => isRecord(named) && Object.hasOwn(named, String(name)))
      );
    }
    if (keyword === "$schema") return typeof value === "string" && SCHEMA_NAME.test(value);
    if (keyword === "format") return typeof value === "string" && /^[a-z-]{1,24}$/.test(value);
    return STRUCTURE.has(keyword) && isPlain(value);
  });
}

const SCHEMA_NAME = /^https?:\/\/json-schema\.org\/[\w/-]+#?$/;

/** The values that a schema names, down to the names inside it, which have their own. */
function valuesOf(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(valuesOf);
  if (!isRecord(node)) return [];
  return Object.entries(node).flatMap(([keyword, value]) => {
    if (keyword === "properties" || DROPPED.has(keyword)) return [];
    if (keyword === "const" || (keyword === "enum" && Array.isArray(value)))
      return [value].flat().map((item) => String(item));
    return valuesOf(value);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

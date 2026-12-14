import { z } from "zod";

const MAX_OPERATIONS = 128;
const MAX_DEPTH = 32;

const pathSchema = z
  .array(z.union([z.string().max(4096), z.number().int().nonnegative()]))
  .max(MAX_DEPTH);

const operationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("set"), path: pathSchema, value: z.unknown() }),
  z.object({ op: z.literal("remove"), path: pathSchema }),
]);
const patchSchema = z.array(operationSchema).max(MAX_OPERATIONS);
type Operation =
  | { op: "set"; path: (number | string)[]; value: unknown }
  | { op: "remove"; path: (number | string)[] };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Compute and validate patches over serialized projections. */
export function diffTopicValue(before: unknown, after: unknown): Operation[] {
  const operations: Operation[] = [];
  function visit(old: unknown, next: unknown, path: (string | number)[]) {
    if (old === next || operations.length > MAX_OPERATIONS) return;
    if (path.length < MAX_DEPTH) {
      if (Array.isArray(old) && Array.isArray(next) && old.length === next.length) {
        for (let index = 0; index < next.length; index++)
          visit(old[index], next[index], [...path, index]);
        return;
      }
      if (record(old) && record(next)) {
        for (const key of Object.keys(old)) {
          if (!Object.hasOwn(next, key)) operations.push({ op: "remove", path: [...path, key] });
        }
        for (const [key, value] of Object.entries(next))
          visit(Object.hasOwn(old, key) ? old[key] : undefined, value, [...path, key]);
        return;
      }
    }
    operations.push({ op: "set", path, value: next });
  }
  // Strip optional fields that are absent on the wire before recording patch paths.
  const next: unknown = JSON.parse(JSON.stringify(after));
  visit(JSON.parse(JSON.stringify(before)), next, []);
  if (!patchSchema.safeParse(operations).success) return [{ op: "set", path: [], value: next }];
  return operations;
}

/** Apply to an isolated copy. The caller validates the result against the topic schema. */
export function applyTopicPatch(before: unknown, changes: unknown): unknown {
  let result: unknown = JSON.parse(JSON.stringify(before));
  for (const operation of patchSchema.parse(changes)) {
    let parent = result;
    for (const key of operation.path.slice(0, -1)) {
      if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, key))
        throw new Error("Missing topic patch path.");
      parent = Reflect.get(parent, key);
    }
    const key = operation.path.at(-1);
    if (key === undefined) {
      if (operation.op !== "set") throw new Error("Cannot remove the topic projection.");
      result = operation.value;
    } else if (Array.isArray(parent)) {
      if (operation.op !== "set" || typeof key !== "number" || key >= parent.length)
        throw new Error("Invalid topic array patch.");
      parent[key] = operation.value;
    } else if (record(parent) && typeof key === "string") {
      if (operation.op === "remove") delete parent[key];
      else
        Object.defineProperty(parent, key, {
          value: operation.value,
          writable: true,
          enumerable: true,
          configurable: true,
        });
    } else throw new Error("Invalid topic patch path.");
  }
  return result;
}

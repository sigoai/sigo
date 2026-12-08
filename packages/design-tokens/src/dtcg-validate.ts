/**
 * DTCG (Format Module 2025.10) format validator covering types emitted by this repo:
 * each token has `$type` (own or inherited from a group), value shape matches its type, aliases `{a.b.c}` point to same-type tokens without cycles,
 * and names omit `{`, `}`, `.` and leading `$`. Returns a list of issues; empty array means valid.
 */

const SUPPORTED_TYPES = new Set(["color", "dimension", "shadow"]);
const ALIAS = /^\{([^{}]+)\}$/;

interface FoundToken {
  readonly path: string;
  readonly type: string | undefined;
  readonly value: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collect(
  node: Record<string, unknown>,
  path: readonly string[],
  inherited: string | undefined,
  tokens: Map<string, FoundToken>,
  errors: string[],
): void {
  const ownType = node.$type;
  if (ownType !== undefined && typeof ownType !== "string") {
    errors.push(`${path.join(".") || "<root>"}：$type 不是字符串`);
  }
  const type = typeof ownType === "string" ? ownType : inherited;
  if ("$value" in node) {
    tokens.set(path.join("."), { path: path.join("."), type, value: node.$value });
    return;
  }
  for (const [key, child] of Object.entries(node)) {
    if (key.startsWith("$")) continue;
    const childPath = [...path, key];
    if (/[{}.]/.test(key)) errors.push(`${childPath.join(".")}：名字不能含 { } .`);
    if (!isRecord(child)) {
      errors.push(`${childPath.join(".")}：组或 token 必须是对象`);
      continue;
    }
    collect(child, childPath, type, tokens, errors);
  }
}

function inUnit(value: unknown): boolean {
  return typeof value === "number" && value >= 0 && value <= 1;
}

function colorErrors(value: unknown): string[] {
  if (!isRecord(value)) return ["color 值必须是对象"];
  const errors: string[] = [];
  if (value.colorSpace !== "srgb") errors.push(`colorSpace 不是 srgb：${String(value.colorSpace)}`);
  const components = value.components;
  if (!Array.isArray(components) || components.length !== 3 || !components.every(inUnit)) {
    errors.push("components 必须是 3 个 0~1 的数");
  }
  if (value.alpha !== undefined && !inUnit(value.alpha)) errors.push("alpha 必须在 0~1");
  if (
    value.hex !== undefined &&
    !(typeof value.hex === "string" && /^#[0-9a-f]{6}$/i.test(value.hex))
  ) {
    errors.push(`hex 不是 #rrggbb：${JSON.stringify(value.hex)}`);
  }
  return errors;
}

function dimensionErrors(value: unknown, nonNegative = false): string[] {
  if (!isRecord(value)) return ["dimension 值必须是对象"];
  const errors: string[] = [];
  if (typeof value.value !== "number" || !Number.isFinite(value.value))
    errors.push("value 必须是数");
  else if (nonNegative && value.value < 0) errors.push("blur 不能为负");
  if (value.unit !== "px" && value.unit !== "rem")
    errors.push(`unit 只能是 px / rem：${String(value.unit)}`);
  return errors;
}

function shadowErrors(value: unknown): string[] {
  const layers = Array.isArray(value) ? value : [value];
  return layers.flatMap((layer, index) => {
    if (!isRecord(layer)) return [`第 ${index} 层必须是对象`];
    const errors = [
      ...(typeof layer.color === "string" && ALIAS.test(layer.color)
        ? []
        : colorErrors(layer.color)),
      ...dimensionErrors(layer.offsetX),
      ...dimensionErrors(layer.offsetY),
      ...dimensionErrors(layer.blur, true),
      ...dimensionErrors(layer.spread),
    ];
    if (layer.inset !== undefined && typeof layer.inset !== "boolean")
      errors.push("inset 必须是布尔");
    return errors.map((error) => `第 ${index} 层 ${error}`);
  });
}

function valueErrors(type: string, value: unknown): string[] {
  if (type === "color") return colorErrors(value);
  if (type === "dimension") return dimensionErrors(value);
  return shadowErrors(value);
}

/** Follow the alias chain to the terminal token; return an error string on broken link or cycle. */
function resolveAlias(
  start: FoundToken,
  tokens: ReadonlyMap<string, FoundToken>,
): string | undefined {
  const seen = new Set([start.path]);
  let current = start;
  while (typeof current.value === "string") {
    const target = ALIAS.exec(current.value)?.[1];
    if (target === undefined) return `值 ${current.value} 不是别名也不是 ${start.type} 值`;
    const next = tokens.get(target);
    if (!next) return `别名 {${target}} 指向不存在的 token`;
    if (next.type !== start.type)
      return `别名 {${target}} 的类型是 ${String(next.type)}，不是 ${String(start.type)}`;
    if (seen.has(target)) return `别名成环：{${target}}`;
    seen.add(target);
    current = next;
  }
  return undefined;
}

export function validateDtcg(document: unknown): string[] {
  if (!isRecord(document)) return ["<root>：文档必须是对象"];
  const tokens = new Map<string, FoundToken>();
  const errors: string[] = [];
  collect(document, [], undefined, tokens, errors);
  if (tokens.size === 0) errors.push("<root>：没有 token");
  for (const token of tokens.values()) {
    if (token.type === undefined) {
      errors.push(`${token.path}：缺 $type（自身和上级组都没写）`);
      continue;
    }
    if (!SUPPORTED_TYPES.has(token.type)) {
      errors.push(`${token.path}：不支持的 $type ${token.type}`);
      continue;
    }
    if (typeof token.value === "string") {
      const problem = resolveAlias(token, tokens);
      if (problem) errors.push(`${token.path}：${problem}`);
      continue;
    }
    for (const error of valueErrors(token.type, token.value))
      errors.push(`${token.path}：${error}`);
  }
  return errors;
}

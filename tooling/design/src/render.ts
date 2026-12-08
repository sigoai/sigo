import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

import {
  attr,
  childrenOf,
  isElement,
  isText,
  parseBoard,
  type BoardSource,
  type ChildNode,
  type Element,
} from "./board-source.ts";
import { DESIGN_DIR, readDataProps } from "./boards.ts";

/**
 * Local rendering of boards: expands `.dc.html` into static HTML in node, then hands it to the browser to capture.
 *
 * The template semantics of the canvas runtime (Claude Design) are small: `{{ path }}` only does dot lookups; `<sc-if value>` branches;
 * `<sc-for list as>` loops (`$index` is available); `<dc-import name>` mounts another board in the same directory, and the other attributes
 * are passed as the child board's props after kebab-to-camel conversion; the content of `<helmet>` goes into `<head>`. The script is
 * `class Component extends DCLogic`, and `renderVals()` returns the template's input. Screenshots only need the first frame, so events,
 * state updates and lifecycle hooks are not executed.
 */

type Scope = Record<string, unknown>[];
type Props = Record<string, unknown>;

export type RenderedBoard = {
  /** HTML to place in `<head>`: stylesheet links from the board's and child boards' `<head>`, and the `<helmet>` content, deduplicated. */
  head: string[];
  /** HTML of the `<x-dc>` template after expansion. */
  body: string;
  /** Template names that cannot be found, as `board:name`. */
  missing: string[];
  lang: string;
};

export class RenderError extends Error {
  override name = "RenderError";
}

const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);
/** HTML boolean attributes: written as a valueless attribute when true, omitted when false. */
const BOOLEAN_ATTRS = new Set([
  "disabled",
  "hidden",
  "checked",
  "selected",
  "readonly",
  "required",
  "open",
  "multiple",
]);
const HOLE = /\{\{\s*([^}]*?)\s*\}\}/g;
const WHOLE_HOLE = /^\{\{\s*([^}]*?)\s*\}\}$/;

const escapeText = (text: string) =>
  text.replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]!);
const escapeAttr = (text: string) =>
  text.replace(/[&"]/g, (char) => ({ "&": "&amp;", '"': "&quot;" })[char]!);
const camel = (name: string) => name.replace(/-([a-z])/g, (_, char: string) => char.toUpperCase());

function literal(path: string): { ok: true; value: unknown } | { ok: false } {
  if (path === "true") return { ok: true, value: true };
  if (path === "false") return { ok: true, value: false };
  if (path === "null") return { ok: true, value: null };
  if (path === "undefined") return { ok: true, value: undefined };
  if (/^-?\d+(\.\d+)?$/.test(path)) return { ok: true, value: Number(path) };
  const quoted = /^(['"])(.*)\1$/.exec(path);
  if (quoted) return { ok: true, value: quoted[2] };
  return { ok: false };
}

/** Dot lookup for `{{ a.b.c }}`: finds the first segment from the innermost scope; undefined when not found (the canvas is silent too). */
export function lookup(scope: Scope, path: string, missing?: Set<string>): unknown {
  const fixed = literal(path);
  if (fixed.ok) return fixed.value;
  const [head = "", ...rest] = path.split(".");
  let value: unknown = undefined;
  let found = false;
  for (let index = scope.length - 1; index >= 0; index--) {
    const frame = scope[index]!;
    if (head in frame) {
      value = frame[head];
      found = true;
      break;
    }
  }
  if (!found) missing?.add(head);
  for (const key of rest) {
    if (value === null || value === undefined) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/** Turns template values into text as React does: primitive values are written as-is, arrays are concatenated item by item, and null / undefined / booleans / objects produce no text. */
function stringOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (Array.isArray(value)) return value.map(stringOf).join("");
  return "";
}

const interpolate = (text: string, scope: Scope, missing?: Set<string>) =>
  text.replace(HOLE, (_, path: string) => stringOf(lookup(scope, path, missing)));

/** Parse result and script component class for one board in the board directory; read only once per render. */
type LoadedBoard = { source: BoardSource; component: new (props: Props) => unknown; lang: string };

export type BoardLoader = (name: string) => LoadedBoard;

/** Runs the board script to get the `Component` class. The script is evaluated in an isolated vm context, and is given only `DCLogic`. */
export function loadComponent(script: string, label: string): new (props: Props) => unknown {
  class DCLogic {
    props: Props;
    state: Record<string, unknown> = {};
    constructor(props: Props) {
      this.props = props;
    }
    setState() {}
    forceUpdate() {}
  }
  try {
    const component: unknown = runInNewContext(
      `${script}\n;Component`,
      { DCLogic },
      {
        filename: label,
        timeout: 1000,
      },
    );
    if (typeof component !== "function")
      throw new RenderError(`${label} script does not define Component`);
    return component as new (props: Props) => unknown;
  } catch (error) {
    if (error instanceof RenderError) throw error;
    throw new RenderError(`${label} script cannot run: ${(error as Error).message}`);
  }
}

export function boardLoader(root: string): BoardLoader {
  const cache = new Map<string, LoadedBoard>();
  return (name) => {
    const cached = cache.get(name);
    if (cached) return cached;
    const file = join(root, DESIGN_DIR, `${name}.dc.html`);
    if (!existsSync(file))
      throw new RenderError(`<dc-import name="${name}"> cannot find ${name}.dc.html`);
    const source = parseBoard(readFileSync(file, "utf8"));
    const script = source.elements.find(
      (element) => element.tagName === "script" && attr(element, "type") === "text/x-dc",
    );
    const text = script
      ? script.childNodes
          .filter(isText)
          .map((node) => node.value)
          .join("")
      : "";
    const component = text
      ? loadComponent(text, `${name}.dc.html`)
      : (class {
          renderVals() {
            return {};
          }
        } as unknown as new (props: Props) => unknown);
    const html = source.elements.find((element) => element.tagName === "html");
    const loaded = { source, component, lang: (html && attr(html, "lang")) ?? "en-US" };
    cache.set(name, loaded);
    return loaded;
  };
}

/** Runs `renderVals()` and returns the root of the template scope. */
export function renderVals(board: LoadedBoard, props: Props, label: string): Props {
  try {
    const instance = new board.component(props) as {
      renderVals?: () => unknown;
      render?: () => unknown;
    };
    // The canvas only calls renderVals(); boards written with render() come out blank on the canvas (found during calibration on 2026-12-03)
    if (!instance.renderVals && instance.render) {
      throw new RenderError(
        `${label} puts its template inputs in render(), but the canvas only accepts renderVals(): rename it`,
      );
    }
    const vals = instance.renderVals?.() ?? {};
    if (typeof vals !== "object" || vals === null)
      throw new RenderError(`${label} renderVals() did not return an object`);
    return vals as Props;
  } catch (error) {
    if (error instanceof RenderError) throw error;
    throw new RenderError(`${label} renderVals() failed: ${(error as Error).message}`);
  }
}

/**
 * Props passed when a board is opened in the canvas: the attribute editor defaults, overridden by the given state. The values of enum / boolean axes
 * are passed as strings (e.g. `focused=false`), and boolean axes are converted back to booleans.
 */
export function boardProps(html: string, state: Record<string, string>): Props {
  const definitions = readDataProps(html) as Record<
    string,
    { editor?: unknown; default?: unknown }
  >;
  const props: Props = {};
  for (const [name, definition] of Object.entries(definitions)) {
    if (name.startsWith("$") || typeof definition !== "object" || definition === null) continue;
    if ("default" in definition) props[name] = definition.default;
  }
  for (const [name, value] of Object.entries(state)) {
    const boolean = definitions[name]?.editor === "boolean";
    props[name] = boolean ? value === "true" : value;
  }
  return props;
}

type Context = {
  load: BoardLoader;
  head: Set<string>;
  depth: number;
  /** Names in template holes whose first segment is not found in any scope, with the board name; usually a typo or a renderVals return that was left out. */
  missing: Set<string>;
  board: string;
};

function headOf(source: BoardSource): string[] {
  const out: string[] = [];
  const head = source.elements.find((element) => element.tagName === "head");
  for (const node of head ? childrenOf(head) : []) {
    if (isElement(node) && node.tagName === "link") out.push(serializeStatic(node));
  }
  const helmet = source.elements.find((element) => element.tagName === "helmet");
  for (const node of helmet ? childrenOf(helmet) : []) {
    if (isElement(node)) out.push(serializeStatic(node));
  }
  return out;
}

/** Elements without template holes (link / style inside `<head>` and `<helmet>`) are written back as-is. */
function serializeStatic(element: Element): string {
  const attrs = element.attrs.map((item) => ` ${item.name}="${escapeAttr(item.value)}"`).join("");
  if (VOID.has(element.tagName)) return `<${element.tagName}${attrs}>`;
  const inner = childrenOf(element)
    .map((node) =>
      isText(node)
        ? element.tagName === "style"
          ? node.value
          : escapeText(node.value)
        : isElement(node)
          ? serializeStatic(node)
          : "",
    )
    .join("");
  return `<${element.tagName}${attrs}>${inner}</${element.tagName}>`;
}

function renderAttrs(element: Element, scope: Scope, missing: Set<string>): string {
  let out = "";
  for (const { name, value } of element.attrs) {
    if (/^on[A-Z]/.test(name) || /^on[a-z]+$/.test(name) || name.startsWith("hint-")) continue;
    const whole = WHOLE_HOLE.exec(value);
    if (whole) {
      const raw = lookup(scope, whole[1]!, missing);
      if (raw === true) {
        out += BOOLEAN_ATTRS.has(name) ? ` ${name}` : ` ${name}="true"`;
        continue;
      }
      if (typeof raw !== "string" && typeof raw !== "number") continue;
      out += ` ${name}="${escapeAttr(String(raw))}"`;
      continue;
    }
    // Literal boolean attributes (such as disabled="false") follow React semantics: a non-empty string is true
    out += ` ${name}="${escapeAttr(interpolate(value, scope, missing))}"`;
  }
  return out;
}

function renderNodes(nodes: ChildNode[], scope: Scope, context: Context): string {
  return nodes.map((node) => renderNode(node, scope, context)).join("");
}

function renderNode(node: ChildNode, scope: Scope, context: Context): string {
  if (isText(node)) return escapeText(interpolate(node.value, scope, context.missing));
  if (!isElement(node)) return "";
  const tag = node.tagName;
  if (tag === "sc-if") {
    const value = WHOLE_HOLE.exec(attr(node, "value") ?? "");
    return value && lookup(scope, value[1]!, context.missing)
      ? renderNodes(childrenOf(node), scope, context)
      : "";
  }
  if (tag === "sc-for") {
    const list = WHOLE_HOLE.exec(attr(node, "list") ?? "");
    const items = list ? lookup(scope, list[1]!, context.missing) : undefined;
    if (!Array.isArray(items)) return "";
    const as = attr(node, "as") ?? "item";
    return items
      .map((item, index) =>
        renderNodes(childrenOf(node), [...scope, { [as]: item, $index: index }], context),
      )
      .join("");
  }
  if (tag === "dc-import") return renderImport(node, scope, context);
  const open = `<${tag}${renderAttrs(node, scope, context.missing)}>`;
  if (VOID.has(tag)) return open;
  const inner =
    tag === "style" || tag === "script"
      ? childrenOf(node)
          .filter(isText)
          .map((text) => text.value)
          .join("")
      : renderNodes(childrenOf(node), scope, context);
  return `${open}${inner}</${tag}>`;
}

function renderImport(element: Element, scope: Scope, context: Context): string {
  const name = attr(element, "name");
  if (!name) throw new RenderError("<dc-import> is missing name");
  if (context.depth > 8) throw new RenderError(`<dc-import name="${name}"> is nested too deeply`);
  const props: Props = {};
  for (const { name: key, value } of element.attrs) {
    if (key === "name" || key.startsWith("hint-")) continue;
    const whole = WHOLE_HOLE.exec(value);
    props[camel(key)] = whole
      ? lookup(scope, whole[1]!, context.missing)
      : interpolate(value, scope, context.missing);
  }
  const child = context.load(name);
  for (const line of headOf(child.source)) context.head.add(line);
  const vals = renderVals(child, props, `${name}.dc.html`);
  const nested = new Set<string>();
  const inner = renderNodes(child.source.template, [vals], {
    ...context,
    depth: context.depth + 1,
    missing: nested,
    board: name,
  });
  for (const hole of nested) context.missing.add(hole.includes(":") ? hole : `${name}:${hole}`);
  // The canvas gives child boards a host element; in the grid it is stretched, so the child board root's height: 100% can fill the cell
  return `<dc-import data-name="${escapeAttr(name)}">${inner}</dc-import>`;
}

/** Expands one board with the given state. */
export function renderBoard(
  load: BoardLoader,
  name: string,
  state: Record<string, string>,
): RenderedBoard {
  const board = load(name);
  const head = new Set(headOf(board.source));
  const vals = renderVals(board, boardProps(board.source.html, state), `${name}.dc.html`);
  const missing = new Set<string>();
  const body = renderNodes(board.source.template, [vals], {
    load,
    head,
    depth: 0,
    missing,
    board: name,
  });
  const holes = [...missing].map((hole) => (hole.includes(":") ? hole : `${name}:${hole}`));
  return { head: [...head], body, lang: board.lang, missing: [...new Set(holes)].toSorted() };
}

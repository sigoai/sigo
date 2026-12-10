import { z } from "zod";

import {
  attr,
  childrenOf,
  isElement,
  isText,
  type BoardSource,
  type ChildNode,
  type Element,
} from "./board-source.ts";
import { readDataProps, type Board } from "./boards.ts";
import { hasLiteralColor } from "./literal-colors.ts";
import { stateValues, type BoardEntry } from "./manifest.ts";
import { renderStates, shotsDir } from "./shots.ts";

/**
 * `<Board>.spec.md`: the board spec for agents to read, fully generated from the `.dc.html` source.
 * Content changes with the source hash and the manifest; for the visuals themselves, see the state screenshots in the same directory.
 */
export const SPEC_NOTICE =
  "<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->";

/** The line in spec.md that records the source hash; design:check uses it to decide whether the spec is stale. */
export const HASH_LINE = /^- Source hash: `(sha256:[0-9a-f]+)`$/m;

const COPY_ATTRIBUTES = [
  "aria-label",
  "aria-description",
  "aria-valuetext",
  "title",
  "placeholder",
  "alt",
  "label",
];

/** Elements kept in the structure tree; the rest (pure layout elements such as div and span) are transparent, and only their children are expanded. */
const STRUCTURAL = new Set([
  "section",
  "header",
  "footer",
  "nav",
  "main",
  "aside",
  "article",
  "form",
  "dialog",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "ul",
  "ol",
  "li",
  "button",
  "a",
  "input",
  "textarea",
  "select",
  "option",
  "label",
  "kbd",
  "code",
  "pre",
  "mark",
  "img",
  "table",
  "svg",
]);

const SEMANTIC_ATTRIBUTES = [
  "role",
  "aria-label",
  "aria-current",
  "aria-pressed",
  "aria-checked",
  "aria-selected",
  "aria-expanded",
  "aria-modal",
  "type",
  "placeholder",
  "title",
];

const TEMPLATE_ONLY = /^\s*(?:\{\{[^}]*\}\}\s*)+$/;
const collapse = (text: string) => text.replace(/\s+/g, " ").trim();
const quote = (text: string) => `“${text.replaceAll("|", "\\|")}”`;

function describe(element: Element): string {
  const tag = element.tagName;
  if (tag === "sc-if") return `if \`${attr(element, "value") ?? ""}\``;
  if (tag === "sc-for") {
    return `each \`${attr(element, "list") ?? ""}\` as \`${attr(element, "as") ?? ""}\``;
  }
  if (tag === "dc-import") return `component **${attr(element, "name") ?? "?"}**`;
  const parts = [tag];
  for (const name of SEMANTIC_ATTRIBUTES) {
    const value = attr(element, name);
    if (value !== undefined && !(tag === "svg" && name !== "aria-label" && name !== "role")) {
      parts.push(`${name}=${quote(collapse(value))}`);
    }
  }
  const href = attr(element, "href");
  if (tag === "a" && href?.endsWith(".dc.html"))
    parts.push(`→ ${href.slice(0, -".dc.html".length)}`);
  return parts.join(" ");
}

function isStructural(element: Element): boolean {
  if (element.tagName.includes("-"))
    return ["sc-if", "sc-for", "dc-import"].includes(element.tagName);
  return (
    STRUCTURAL.has(element.tagName) ||
    attr(element, "role") !== undefined ||
    attr(element, "aria-label") !== undefined
  );
}

function renderTree(nodes: ChildNode[], depth: number, lines: string[]) {
  for (const node of nodes) {
    if (isText(node)) {
      const text = collapse(node.value);
      if (text !== "") lines.push(`${"  ".repeat(depth)}- ${quote(text)}`);
      continue;
    }
    if (!isElement(node) || node.tagName === "style" || node.tagName === "script") continue;
    if (!isStructural(node)) {
      renderTree(childrenOf(node), depth, lines);
      continue;
    }
    if (node.tagName === "svg") {
      lines.push(`${"  ".repeat(depth)}- ${describe(node)}`);
      continue;
    }
    const children: string[] = [];
    renderTree(childrenOf(node), depth + 1, children);
    // Elements with only one text node are written on one line, e.g. button "Terminal".
    const only = children.length === 1 ? /^\s*- (“.*”)$/.exec(children[0]!) : null;
    if (only) {
      lines.push(`${"  ".repeat(depth)}- ${describe(node)} ${only[1]}`);
    } else {
      lines.push(`${"  ".repeat(depth)}- ${describe(node)}`, ...children);
    }
  }
}

function templateCopy(nodes: ChildNode[], out: string[]) {
  for (const node of nodes) {
    if (isText(node)) {
      const text = collapse(node.value);
      if (text !== "" && !TEMPLATE_ONLY.test(text)) out.push(text);
      continue;
    }
    if (!isElement(node) || node.tagName === "style" || node.tagName === "script") continue;
    for (const name of COPY_ATTRIBUTES) {
      const value = attr(node, name);
      if (value !== undefined && collapse(value) !== "" && !TEMPLATE_ONLY.test(value)) {
        out.push(collapse(value));
      }
    }
    templateCopy(childrenOf(node), out);
  }
}

const CJK = /[\u3400-\u9fff]/;
// Style fragments: reference a token, start or end with "property:", contain "; property:", end with a semicolon, or start with a number.
const STYLE_FRAGMENT = /var\(--|;\s*[a-z-]+\s*:|[a-z-]+\s*:\s*$/;
const CSS_LIKE = new RegExp(
  `${STYLE_FRAGMENT.source}|^\\s*[;,)]?\\s*[a-z-]+\\s*:\\s|;\\s*$|^\\s*[\\d.]+(?:px|%|em|rem|ch|ms|s|deg)?\\b|\\d(?:px|pt|ch|rem)\\b|sans-serif|monospace|system-ui`,
);
// Lowercase identifiers (enum values, key names), camelCase identifiers, and file names.
const IDENTIFIER_LIKE = /^[a-z0-9_$./#-]*$|^[a-z]+[A-Z][\w$]*$|^[\w./-]+\.(?:html|js|css|png|svg)$/;

/**
 * Whether a string in a script is copy: strings containing CJK characters count; the rest excludes style fragments, lowercase identifiers (enum values, key names),
 * and file names; what remains (such as UI text like "Inbox" or "pnpm check") counts as copy.
 */
export function isScriptCopy(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === "") return false;
  if (CJK.test(trimmed)) return !STYLE_FRAGMENT.test(trimmed);
  return (
    !CSS_LIKE.test(trimmed) &&
    !IDENTIFIER_LIKE.test(trimmed) &&
    !hasLiteralColor(trimmed) &&
    /[A-Za-z]/.test(trimmed)
  );
}

const unique = (values: string[]) => [...new Set(values)];

const propSchema = z.looseObject({
  editor: z.unknown().optional(),
  options: z.array(z.unknown()).optional(),
  default: z.unknown().optional(),
});

function propsTable(html: string): string {
  let props: Record<string, unknown> = {};
  try {
    const parsed = z.record(z.string(), z.unknown()).safeParse(readDataProps(html));
    if (parsed.success) props = parsed.data;
  } catch {
    // Invalid data-props are reported by the boards check of design:check; here the table is simply left out.
  }
  const rows = Object.entries(props)
    .filter(([name]) => !name.startsWith("$"))
    .map(([name, value]) => {
      const prop = propSchema.safeParse(value);
      const editor = prop.success ? prop.data.editor : undefined;
      const kind =
        editor === "enum"
          ? "enum"
          : editor === "boolean"
            ? "boolean"
            : typeof editor === "string"
              ? editor
              : "data";
      const options =
        editor === "boolean"
          ? "true / false"
          : (prop.success && prop.data.options?.join(" / ")) || "—";
      const fallback =
        prop.success && prop.data.default !== undefined ? JSON.stringify(prop.data.default) : "—";
      return `| \`${name}\` | ${kind} | ${options} | ${fallback.replaceAll("|", "\\|")} |`;
    });
  if (rows.length === 0) return "The board has no attributes.";
  return ["| Attribute | Type | Values | Default |", "| --- | --- | --- | --- |", ...rows].join(
    "\n",
  );
}

function previewSize(html: string): string | undefined {
  try {
    const preview = z
      .object({ $preview: z.object({ width: z.number(), height: z.number() }) })
      .safeParse(readDataProps(html));
    return preview.success
      ? `${preview.data.$preview.width} × ${preview.data.$preview.height}`
      : undefined;
  } catch {
    return undefined;
  }
}

const list = (items: string[], empty: string) =>
  items.length > 0 ? items.map((item) => `- ${item}`).join("\n") : empty;

export function renderBoardSpec(board: Board, source: BoardSource, entries: BoardEntry[]): string {
  const own = entries.filter((entry) => entry.board === board.name);
  const size = previewSize(source.html);
  const titleElement = source.elements.find((element) => element.tagName === "title");
  const pageTitle = titleElement
    ? collapse(
        titleElement.childNodes
          .filter(isText)
          .map((node) => node.value)
          .join(""),
      )
    : "";
  const header = [
    SPEC_NOTICE,
    "",
    `# ${board.title} (${board.name})`,
    "",
    `- Source: [${board.file}](../${board.file})`,
    `- Source hash: \`${source.hash}\``,
    ...(pageTitle ? [`- Page title: ${pageTitle}`] : []),
    ...(board.group ? [`- Group: ${board.group}`] : []),
    ...(size ? [`- Preview size: ${size}`] : []),
    `- Theme: ${board.themes.length > 0 ? board.themes.join(" / ") : "fixed appearance (the board has no theme attribute)"}`,
  ].join("\n");

  const records = own.map((entry) => {
    const state = Object.entries(entry.state)
      .map(([axis, value]) => `${axis}=${stateValues(value).join(" / ")}`)
      .join(", ");
    return `| ${state || "—"} | ${entry.platform} | ${entry.status} | ${entry.exceptions?.length ?? 0} |`;
  });
  const shots = renderStates(board, entries).map((shot) => {
    const state = Object.entries(shot.state)
      .map(([axis, value]) => `${axis}=${value}`)
      .join(", ");
    return `| ${state || "default"} | ${shot.theme} | \`${board.name}/${shot.file}\` |`;
  });

  const imports = source.elements
    .filter((element) => element.tagName === "dc-import")
    .map((element) => {
      const props = element.attrs
        .filter((attribute) => !["name", "hint-size"].includes(attribute.name))
        .map((attribute) => `${attribute.name}=${attribute.value}`);
      return `**${attr(element, "name") ?? "?"}**${props.length > 0 ? ` (${props.join(", ")})` : ""}`;
    });

  const tokens = unique(
    [...source.html.matchAll(/var\(\s*(--[\w-]+)/g)].map((match) => match[1]!),
  ).toSorted();
  const locals = unique(
    source.styles.flatMap((style) =>
      [...style.text.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]!),
    ),
  ).toSorted();

  const tree: string[] = [];
  renderTree(source.template, 0, tree);
  const template: string[] = [];
  templateCopy(source.template, template);
  const script = unique(
    source.scriptStrings.map((item) => collapse(item.text)).filter(isScriptCopy),
  );

  return (
    [
      header,
      "## State table",
      "Board attributes (`data-props` in the canvas attribute editor):",
      propsTable(source.html),
      `Manifest records (\`docs/design/manifest.json\`):`,
      records.length > 0
        ? [
            "| State | Platform | Implementation | Exceptions |",
            "| --- | --- | --- | --- |",
            ...records,
          ].join("\n")
        : "The manifest has no record for this board.",
      `State screenshots (run \`pnpm design:render ${board.name}\` into \`${shotsDir(board.name)}/\`, 2×, not committed):`,
      shots.length > 0
        ? ["| State | Theme | File |", "| --- | --- | --- |", ...shots].join("\n")
        : `The manifest has no record; \`pnpm design:render ${board.name}\` renders the default state.`,
      "## Shared components",
      list(imports, "Does not reference shared components."),
      "## Token",
      tokens.length > 0
        ? tokens.map((token) => `\`${token}\``).join(", ")
        : "Does not reference tokens.",
      ...(locals.length > 0
        ? [
            `Variables defined in the board itself (should move into design-tokens): ${locals.map((token) => `\`${token}\``).join(", ")}`,
          ]
        : []),
      "## Structure",
      "Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.",
      tree.length > 0 ? tree.join("\n") : "The template is empty.",
      "## Copy",
      "### Template",
      list(unique(template).map(quote), "The template has no copy."),
      "### Script (default data and state-switched copy)",
      list(script.map(quote), "The script has no copy."),
    ].join("\n\n") + "\n"
  );
}

/** Reads the source hash recorded in spec.md. */
export function recordedHash(spec: string): string | undefined {
  return HASH_LINE.exec(spec)?.[1];
}

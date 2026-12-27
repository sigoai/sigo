// sigo/web-text-size (design decision 0217): text in the Web app takes its size from a token, and the root keeps the
// browser's font size. oxlint reads classes and style objects; it does not read stylesheets, so
// tooling/tests/web-text-size.test.mjs runs `stylesheetTextSizeViolations` on those of apps/web/src.
import { relative, sep } from "node:path";

const SCOPE = /^apps\/web\/src\/.*(?<!\.test)\.tsx?$/;

const LENGTH = String.raw`-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em|pt|%)`;
const sizeClass = new RegExp(
  String.raw`(?:^|[\s:!])!?(?:text|leading)-(?:\[(?:length:)?[^\]\s]*${LENGTH}[^\]\s]*\]|\((?:length:)[^)\s]*\))`,
);
const fontProperty = /\[(?:font-size|line-height|font):(?!inherit\])[^\]\s]*\]/;
/** Tailwind's own steps, which are not on the scale of the tokens. */
const foreignStep = /(?:^|[\s:!])!?text-(?:xs|sm|base|lg|[2-9]?xl)(?=$|[\s/!])/;
/** Arithmetic that turns the 15px root of the past into 16px, or back. */
const rootArithmetic = /(?:[*/]\s*16\s*\/\s*15|[*/]\s*15\s*\/\s*16)(?![\d.])/;
/** A length in rem that only makes sense for a root that is not 16px: no whole quarter of a pixel. */
const remLength = /(?<![\w.-])(\d*\.\d{4,})rem\b/g;

const ROOT_MESSAGE =
  "The root is the browser's font size, 16px by default: write rem for that, without a correction (decision 0217).";

function correctsRoot(text) {
  if (rootArithmetic.test(text)) return true;
  for (const [, value] of text.matchAll(remLength)) {
    const quarters = Number(value) * 64;
    if (Math.abs(quarters - Math.round(quarters)) > 0.001) return true;
  }
  return false;
}

/** Return whether `filename` is checked by `sigo/web-text-size`. */
export function webTextSizeScope(cwd, filename) {
  return SCOPE.test(relative(cwd, filename).split(sep).join("/"));
}

/** Return a violation message for a string that holds classes or a CSS value, or null when allowed. */
export function textSizeClassViolation(text) {
  if (typeof text !== "string") return null;
  if (sizeClass.test(text) || fontProperty.test(text)) {
    return "Take the size of text from a token (`text-body`, `text-label`) and its line from the spacing scale (`leading-4.5`), not from a number (docs/design/rules/text.md).";
  }
  if (foreignStep.test(text)) {
    return "Tailwind's own text sizes are not on Sigo's scale: name the role, such as `text-body` (docs/design/rules/text.md).";
  }
  return correctsRoot(text) ? ROOT_MESSAGE : null;
}

/** Return a violation message for a style property with a literal value, or null when allowed. */
export function textSizeStyleViolation(key, value) {
  if (key !== "fontSize" && key !== "lineHeight") return null;
  const raw =
    (typeof value === "number" && key === "fontSize") ||
    (typeof value === "string" && new RegExp(LENGTH).test(value));
  return raw
    ? `Take \`${key}\` from a token (\`var(--text-body)\`), not from a number (docs/design/rules/text.md).`
    : null;
}

const cssComment = /\/\*[\s\S]*?\*\//g;
const declaration = /(?<![\w-])(font-size|line-height|font|--text-[\w-]+)\s*:\s*([^;{}]+)/g;
const tokenSize = /^var\(--text-[a-z][\w-]*\)$/;

function declarationViolation(property, value, selector) {
  if (
    property === "font-size" ||
    (property.startsWith("--text-") && !property.includes("--line"))
  ) {
    if (tokenSize.test(value) || value === "inherit") return null;
    if (value === "100%" && /(?:^|[\s,])(?::root|html)$/.test(selector)) return null;
    return `\`${property}: ${value}\` is not a token such as \`var(--text-body)\``;
  }
  if (property === "font") {
    return value === "inherit"
      ? null
      : `\`font: ${value}\` hides a size; set \`font-size\` to a token`;
  }
  return /\dpx\b/.test(value)
    ? `\`${property}: ${value}\` does not grow with the text; use a token or rem`
    : null;
}

/** Return `{ line, message }` for each raw text size in a stylesheet. */
export function stylesheetTextSizeViolations(source) {
  // Comments keep their line breaks, so the lines stay the same.
  const css = source.replace(cssComment, (comment) => comment.replace(/[^\n]/g, " "));
  const violations = [];
  const lineAt = (index) => css.slice(0, index).split("\n").length;
  for (const match of css.matchAll(declaration)) {
    const before = css.slice(0, match.index);
    const open = before.lastIndexOf("{");
    const selector = before
      .slice(Math.max(before.lastIndexOf("}", open), before.lastIndexOf("{", open - 1)) + 1, open)
      .trim();
    const message = declarationViolation(match[1], match[2].trim(), selector);
    if (message) violations.push({ line: lineAt(match.index), message });
  }
  css.split("\n").forEach((text, index) => {
    if (correctsRoot(text)) violations.push({ line: index + 1, message: ROOT_MESSAGE });
  });
  return violations;
}

export const webTextSizeRule = {
  meta: { schema: [], messages: { size: "{{reason}}" } },
  create(context) {
    if (!webTextSizeScope(context.cwd, context.filename)) return {};
    function report(node, reason) {
      if (reason) context.report({ node, messageId: "size", data: { reason } });
    }
    return {
      Literal: (node) => report(node, textSizeClassViolation(node.value)),
      TemplateElement: (node) => report(node, textSizeClassViolation(node.value?.cooked)),
      Property(node) {
        if (node.computed || node.value.type !== "Literal") return;
        report(node, textSizeStyleViolation(node.key.name ?? node.key.value, node.value.value));
      },
    };
  },
};

// sigo/motion: guard rule for motion infrastructure (ADR-0010); unit tests live in tooling/tests/boundaries.test.mjs.
// - Entrypoint: motion packages may only be imported inside apps/web/src/ui/motion/; everywhere else must go through it; mobile uses reanimated.
// - Literals: web shell and UI library must not hardcode duration, easing, or spring literals in `transition`; use transitions / presence presets.
//   Target transform values like `y: 4` are allowed. The 3rd argument `options` of `useAnimate`'s `animate(el, keyframes, options)` is out of scope.
import { relative, sep } from "node:path";

const motionPackage = /^(?:motion|framer-motion|motion-dom|motion-utils)(?:\/|$)/;
const motionEntry = /^apps\/web\/src\/ui\/motion\//;
const literalScope = /^apps\/web\/src\/(?!ui\/motion\/).*(?<!\.test)\.tsx?$/;
const timingKeys = new Set([
  "duration",
  "delay",
  "ease",
  "stiffness",
  "damping",
  "mass",
  "bounce",
  "visualDuration",
]);

function repoPath(cwd, filename) {
  return relative(cwd, filename).split(sep).join("/");
}

/** Return a violation message when an import breaks the motion entrypoint rule, or null. */
export function motionImportViolation(cwd, filename, source) {
  if (typeof source !== "string" || !motionPackage.test(source)) return null;
  const path = repoPath(cwd, filename);
  if (motionEntry.test(path)) return null;
  if (path.startsWith("apps/mobile/")) {
    return "Mobile animates with react-native-reanimated and ui/foundation/motionTokens, not motion.";
  }
  return "Import motion through apps/web/src/ui/motion/index.ts, not the motion packages directly.";
}

/** Whether the file is in scope for transition literal checks (web shell and UI library, excluding motion entrypoint and tests). */
export function motionLiteralScope(cwd, filename) {
  return literalScope.test(repoPath(cwd, filename));
}

/** Whether a timing key inside `transition` uses a literal (number, string, or numeric literal array). */
export function isTimingLiteral(key, value) {
  if (!timingKeys.has(key)) return false;
  if (value.type === "Literal")
    return typeof value.value === "number" || typeof value.value === "string";
  if (value.type === "UnaryExpression") return value.argument.type === "Literal";
  if (value.type === "ArrayExpression") {
    return (
      value.elements.length > 0 && value.elements.every((element) => element?.type === "Literal")
    );
  }
  return false;
}

function keyName(node) {
  if (node.computed) return undefined;
  if (node.key.type === "Identifier") return node.key.name;
  return typeof node.key.value === "string" ? node.key.value : undefined;
}

/** Whether an object literal is nested under `transition`: `transition={{...}}`, `transition: {...}`, including per-property nested maps. */
function insideTransition(objectNode) {
  let current = objectNode;
  while (current?.type === "ObjectExpression") {
    const parent = current.parent;
    if (parent?.type === "Property") {
      if (keyName(parent) === "transition") return true;
      current = parent.parent;
      continue;
    }
    if (parent?.type === "JSXExpressionContainer" && parent.parent?.type === "JSXAttribute") {
      return parent.parent.name?.name === "transition";
    }
    return false;
  }
  return false;
}

export const motionRule = {
  meta: { schema: [], messages: { motion: "{{reason}}" } },
  create(context) {
    const report = (node, reason) =>
      context.report({ node, messageId: "motion", data: { reason } });
    function checkSource(node, source) {
      const reason = motionImportViolation(context.cwd, context.filename, source?.value);
      if (reason) report(node, reason);
    }
    const visitors = {
      ImportDeclaration: (node) => checkSource(node, node.source),
      ExportNamedDeclaration: (node) => node.source && checkSource(node, node.source),
      ExportAllDeclaration: (node) => checkSource(node, node.source),
      ImportExpression: (node) => node.source.type === "Literal" && checkSource(node, node.source),
    };
    if (!motionLiteralScope(context.cwd, context.filename)) return visitors;
    return {
      ...visitors,
      Property(node) {
        const key = keyName(node);
        if (key === undefined || !isTimingLiteral(key, node.value)) return;
        if (!insideTransition(node.parent)) return;
        report(
          node,
          `Motion \`${key}\` comes from transitions / presence presets or motion tokens, not a literal.`,
        );
      },
    };
  },
};

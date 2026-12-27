// oxlint JS plugin: repository-specific rules.
// - boundaries: package boundaries and React-free layering (logic in boundaries.mjs, unit tests in tooling/tests/boundaries.test.mjs).
// - disable-reason: eslint-/oxlint- disable comments must include `-- <reason>`.
// - english-comments: forbid CJK characters and CJK/full-width punctuation in code comments (ADR-0029).
// - shell-visual-literal: web/mobile shell code (outside ui/) must not use literal colors or hardcoded font sizes;
//   web also forbids px arbitrary classes and px style values. Scope is defined in SHELL_SCOPES below.
// - motion: motion entrypoints and transition literals (logic in motion-rule.mjs).
// - ui-copy: forbid CJK characters in non-test Web and Mobile UI source files (ADR-0029 / SIGO-337),
//   with explicit exemptions for font warmup and legitimate CJK/IME utility modules.
// - blue-in-progress-only / no-unread-dot / no-dim-unfocused-pane / no-emoji-icon: machine-checkable design
//   decisions 0008, 0009, 0023, and 0019 (logic in design-decision-rules.mjs).
// - derive-from-schema: forbid hand-written string literal unions duplicating @sigo/*/contract z.enum schemas
//   (logic in derive-from-schema-rule.mjs).
// - no-test-doubles: production code never imports scripted models or names test-only switches
//   (ADR-0057, logic in test-double-rule.mjs).
// - terminology: block names retired by the Workspace / Space / Document rename (ADR-0056; logic and allowlists in
//   terminology-rule.mjs).
// - no-function-style: NativeWind drops a function `style` (logic in no-function-style-rule.mjs).
// - plain-spread: NSH evaluates a computed JSX spread at every prop read (logic in plain-spread-rule.mjs).
// - web-text-size: Web text takes its size from a token (design decision 0217, logic in web-text-size-rule.mjs).
// - sqlite-reader: production SQLite reads go through openSqliteReader (ADR-0068, logic in sqlite-reader-rule.mjs).
import { relative, sep } from "node:path";

import { boundaryRule } from "./boundaries.mjs";
import { deriveFromSchemaRule } from "./derive-from-schema-rule.mjs";
import { designDecisionRules } from "./design-decision-rules.mjs";
import { motionRule } from "./motion-rule.mjs";
import { noFunctionStyleRule } from "./no-function-style-rule.mjs";
import { noPseudoHttpShimRule } from "./no-pseudo-http-shim-rule.mjs";
import { plainSpreadRule } from "./plain-spread-rule.mjs";
import { sqliteReaderRule } from "./sqlite-reader-rule.mjs";
import { stateRule } from "./state-rule.mjs";
import { terminologyRule } from "./terminology-rule.mjs";
import { noTestDoublesRule } from "./test-double-rule.mjs";
import { webTextSizeRule } from "./web-text-size-rule.mjs";

const directive = /^\s*(?:eslint|oxlint)-disable(?:-next-line|-line)?(?=\s|$)/;

/** Return a message when a disable comment lacks a reason, or null when not a disable comment or valid. */
export function missingDisableReason(comment) {
  if (!directive.test(comment)) return null;
  const reason = comment
    .split(/\s--\s/)
    .slice(1)
    .join(" -- ")
    .trim();
  return reason ? null : "Disable comments must explain why: `-- <reason>`.";
}

const disableReasonRule = {
  meta: { schema: [], messages: { missing: "{{reason}}" } },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const reason = missingDisableReason(comment.value);
          if (reason) context.report({ loc: comment.loc, messageId: "missing", data: { reason } });
        }
      },
    };
  },
};

/**
 * Visual-literal regression gate (SIGO-91; SIGO-84 review merged shell-hex-color). Single scope table,
 * excluding component library `ui/` and tests:
 * - web: ts/tsx under `apps/web/src`. Stylesheets such as `apps/web/src/styles.css` are not linted
 *   by oxlint, so their px values are outside this rule.
 * - mobile: ts/tsx under `apps/mobile/src`, also excluding generated `platform/theme/`. NativeWind
 *   layout arbitrary values like `h-[52px]` in mobile shell code are outside this rule.
 * Checks colors and typography only (plus px on web); icon props like `size={18}` are not flagged.
 */
const SHELL_SCOPES = [
  { shell: "web", path: /^apps\/web\/src\/(?!ui\/).*(?<!\.test)\.tsx?$/ },
  { shell: "mobile", path: /^apps\/mobile\/src\/(?!ui\/|platform\/theme\/).*(?<!\.test)\.tsx?$/ },
  { shell: "desktop", path: /^apps\/desktop\/src\/(?!ui\/).*(?<!\.test)\.tsx?$/ },
];
const pxArbitrary = /\[[^\]\s]*\dpx[^\]\s]*\]/;
const pxLength = /(?:^|[\s(,])-?(?:\d+\.?\d*|\.\d+)px\b/;
const hexArbitrary = /-\[#[0-9a-f]{3,8}\]/i;
const colorFunction = /\b(?:rgba?|hsla?|oklch|oklab|lab|lch|color-mix)\(/i;
const hexColor = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
/** Style object typography keys governed by tokens (`fontWeight` is not a token value and is allowed). */
const typeKeys = new Set(["fontSize", "lineHeight", "letterSpacing"]);

/** Return which shell (`web` / `mobile`) a file belongs to, or null when outside scope. */
export function visualShellOf(cwd, filename) {
  const path = relative(cwd, filename).split(sep).join("/");
  return SHELL_SCOPES.find((scope) => scope.path.test(path))?.shell ?? null;
}

/** Return whether a string contains a literal color (`#hex`, `rgb()`, `oklch()`, or `-[#hex]` class). */
export function isColorLiteral(text) {
  const value = text.trim();
  return hexColor.test(value) || colorFunction.test(value) || hexArbitrary.test(value);
}

/** Return a violation message for visual literals in shell code strings, or null when allowed. */
export function shellVisualLiteral(cwd, filename, text) {
  const shell = visualShellOf(cwd, filename);
  if (shell === null) return null;
  if (shell === "web" && pxArbitrary.test(text)) {
    return "Web shell classes take sizes from design-tokens utilities, not `[…px]` arbitrary values.";
  }
  if (isColorLiteral(text)) {
    return "Shell code takes colors from design-tokens semantic slots, not literal color values.";
  }
  return null;
}

/**
 * Return a violation message for style-object properties. `value` is a literal (number or string), or
 * undefined for non-literal expressions.
 * - web: blocks any px string value like `"12px"`, plus literal numbers on typography keys.
 * - mobile: blocks typography keys regardless of value (type ramp comes from `text-*` classes).
 */
export function shellVisualProperty(shell, key, value) {
  if (shell === "web" && typeof value === "string" && pxLength.test(value)) {
    return `Web shell styles take \`${key}\` from design-tokens utilities, not a px value.`;
  }
  if (!typeKeys.has(key)) return null;
  if (shell === "mobile") {
    return `Mobile shell styles take type from the type ramp (text-* classes), not \`${key}\`.`;
  }
  if (typeof value === "number") {
    return `Shell styles take \`${key}\` from design-tokens, not a literal number.`;
  }
  return null;
}

/** Extract a literal property value: number (including unary negation) or string; otherwise undefined. */
function literalValue(node) {
  if (node.type === "Literal") return node.value;
  if (
    node.type === "UnaryExpression" &&
    node.operator === "-" &&
    node.argument.type === "Literal"
  ) {
    return typeof node.argument.value === "number" ? -node.argument.value : undefined;
  }
  return undefined;
}

function propertyKey(node) {
  if (node.computed) return undefined;
  if (node.key.type === "Identifier") return node.key.name;
  return typeof node.key.value === "string" ? node.key.value : undefined;
}

const shellVisualLiteralRule = {
  meta: { schema: [], messages: { literal: "{{reason}}" } },
  create(context) {
    const shell = visualShellOf(context.cwd, context.filename);
    if (shell === null) return {};
    function check(node, text) {
      if (typeof text !== "string") return;
      const reason = shellVisualLiteral(context.cwd, context.filename, text);
      if (reason) context.report({ node, messageId: "literal", data: { reason } });
    }
    return {
      Literal: (node) => check(node, node.value),
      TemplateElement: (node) => check(node, node.value?.cooked),
      Property(node) {
        const key = propertyKey(node);
        if (key === undefined) return;
        const reason = shellVisualProperty(shell, key, literalValue(node.value));
        if (reason) context.report({ node, messageId: "literal", data: { reason } });
      },
    };
  },
};

/**
 * Contract phase (ADR-0029 / SIGO-337): forbid CJK characters in non-test Web and Mobile UI
 * source files (including `ui/**`). Comments and RegExp literals are never checked here
 * (comments are checked by `sigo/english-comments`).
 */
const UI_COPY_SCOPE = /^apps\/(?:web|mobile|desktop)\/src\/.*\.tsx?$/;
const UI_COPY_EXCLUDED =
  /(?:\.test\.|\.spec\.|\/test\/|\/testing\/|\.generated\.|^apps\/mobile\/src\/platform\/theme\/)/;
const cjkCharacter = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;

/** Return a violation message when a comment contains CJK characters or full-width punctuation, or null when allowed. */
export function englishCommentViolation(comment) {
  if (typeof comment !== "string" || comment.length === 0) return null;
  if (!cjkCharacter.test(comment)) return null;
  return "Code comments must be in English with ASCII punctuation (ADR-0029); use `// oxlint-disable-next-line sigo/english-comments -- <reason>` for intentional CJK examples.";
}

const englishCommentsRule = {
  meta: {
    schema: [],
    messages: {
      violation: "{{reason}}",
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const reason = englishCommentViolation(comment.value);
          if (reason)
            context.report({ loc: comment.loc, messageId: "violation", data: { reason } });
        }
      },
    };
  },
};

/** Return whether `filename` is checked by `sigo/ui-copy`. */
export function uiCopyScope(cwd, filename) {
  const path = relative(cwd, filename).split(sep).join("/");
  if (!UI_COPY_SCOPE.test(path)) return false;
  return !UI_COPY_EXCLUDED.test(path);
}

/** Return a violation message when UI copy contains CJK characters, or null when allowed. */
export function uiCopyViolation(cwd, filename, text) {
  if (typeof text !== "string" || text.length === 0) return null;
  if (!uiCopyScope(cwd, filename)) return null;
  if (!cjkCharacter.test(text)) return null;
  return "Product UI copy must be in English (ADR-0029); do not introduce CJK characters in non-test Web/Mobile source files.";
}

const uiCopyRule = {
  meta: {
    schema: [],
    messages: {
      violation: "{{reason}}",
    },
  },
  create(context) {
    if (!uiCopyScope(context.cwd, context.filename)) return {};
    function check(node, text) {
      const reason = uiCopyViolation(context.cwd, context.filename, text);
      if (reason) context.report({ node, messageId: "violation", data: { reason } });
    }
    return {
      JSXText: (node) => check(node, node.value),
      JSXAttribute(node) {
        if (node.value?.type === "Literal" && !node.value.regex) {
          check(node.value, node.value.value);
        }
      },
      Literal(node) {
        if (node.regex || node.parent?.type === "JSXAttribute") return;
        check(node, node.value);
      },
      TemplateElement: (node) => check(node, node.value?.cooked),
    };
  },
};

export default {
  meta: { name: "sigo" },
  rules: {
    boundaries: boundaryRule,
    state: stateRule,
    "disable-reason": disableReasonRule,
    "english-comments": englishCommentsRule,
    "shell-visual-literal": shellVisualLiteralRule,
    motion: motionRule,
    "ui-copy": uiCopyRule,
    "derive-from-schema": deriveFromSchemaRule,
    "no-test-doubles": noTestDoublesRule,
    "no-function-style": noFunctionStyleRule,
    "plain-spread": plainSpreadRule,
    "no-pseudo-http-shim": noPseudoHttpShimRule,
    terminology: terminologyRule,
    "sqlite-reader": sqliteReaderRule,
    "web-text-size": webTextSizeRule,
    ...designDecisionRules,
  },
};

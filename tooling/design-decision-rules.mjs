// Machine-checkable design decisions (SIGO-147), unit-tested in tooling/tests/design-decision-rules.test.mjs:
// - blue-in-progress-only (Decision 0008): blue only indicates "In progress". `status-active*` appears only in the status mapping table,
//   and the rendering layer must not use Tailwind blue palette classes (blue / sky / cyan). Indigo brand color (0017) is not a status blue and is allowed.
// - no-unread-dot (Decision 0009): unread is indicated only by bold titles, not by conditionally rendering colored dots or Dot / Badge components.
// - no-dim-unfocused-pane (Decision 0023): do not reduce opacity conditionally based on focus/unfocused state. Interactive states like `disabled:`, hover,
//   and `focus-visible:` are out of scope.
// - no-emoji-icon (Decision 0019): rendering strings must not use emoji or icon-like symbol glyphs such as ✓✕✔✖;
//   comments are excluded, keycap glyphs (⏎ ⌘ ⇧ ⌄) do not count as icons, and user content under `emoji` / `reaction` names is exempt.
// Scope: web / mobile / desktop rendering layer ts/tsx (including ui/ component libraries), excluding tests, test doubles, and generated artifacts.
import { relative, sep } from "node:path";

const RENDER_SCOPE = /^apps\/(?:web|mobile|desktop)\/src\/.*\.(?:ts|tsx|cts|mts)$/;
const RENDER_EXCLUDED =
  /(?:\.test\.|\.spec\.|\/test\/|\/testing\/|^apps\/mobile\/src\/platform\/theme\/)/;

function repoPath(cwd, filename) {
  return relative(cwd, filename).split(sep).join("/");
}

/** Whether the file is within design-decision rule scope (rendering source, excluding tests and generated artifacts). */
export function designRuleScope(cwd, filename) {
  const path = repoPath(cwd, filename);
  return RENDER_SCOPE.test(path) && !RENDER_EXCLUDED.test(path);
}

/** Traverse child AST nodes (skipping parent back-references and location metadata). */
function children(node) {
  const result = [];
  for (const key of Object.keys(node)) {
    if (key === "parent" || key === "loc" || key === "range") continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) if (item && typeof item.type === "string") result.push(item);
    } else if (value && typeof value.type === "string") {
      result.push(value);
    }
  }
  return result;
}

function some(node, predicate) {
  if (!node) return false;
  if (predicate(node)) return true;
  return children(node).some((child) => some(child, predicate));
}

/** All string literals and template quasis in the subtree. */
function strings(node) {
  const result = [];
  some(node, (current) => {
    if (current.type === "Literal" && typeof current.value === "string") result.push(current.value);
    if (current.type === "TemplateElement") result.push(current.value?.cooked ?? "");
    return false;
  });
  return result;
}

function nameOf(node) {
  if (node?.type === "Identifier" || node?.type === "JSXIdentifier") return node.name;
  if (node?.type === "MemberExpression" || node?.type === "JSXMemberExpression") {
    return node.computed ? undefined : nameOf(node.property);
  }
  return undefined;
}

const FUNCTION_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

/** Direct child of `ancestor` containing `node` (used to locate conditional branches). */
function within(ancestor, node) {
  let current = node;
  while (current && current.parent !== ancestor) current = current.parent;
  return current;
}

/** Walk outward from `node` to collect guarding conditions (`test && ...` right side, `test ? ... : ...` branches), stopping at function boundaries. */
function guardingTests(node) {
  const tests = [];
  let current = node.parent;
  while (current && !FUNCTION_TYPES.has(current.type)) {
    const branch = within(current, node);
    if (current.type === "LogicalExpression" && branch === current.right) tests.push(current.left);
    if (current.type === "ConditionalExpression" && branch !== current.test) {
      tests.push(current.test);
    }
    current = current.parent;
  }
  return tests;
}

// ---------------------------------------------------------------- blue-in-progress-only

/** Status mapping files uniquely permitted to reference `status-active*`. */
const STATUS_MAP_FILES = new Set([
  "apps/web/src/ui/status-badge.tsx",
  "apps/mobile/src/ui/primitives/status-badge/StatusBadge.tsx",
  "apps/desktop/src/ui/FoldTail.tsx",
  "apps/desktop/src/ui/StateMark.tsx",
  "apps/desktop/src/ui/StatusBadge.tsx",
]);
const blueUtility = /(?:^|[^a-z0-9])(?:[a-z]+-)+(?:blue|sky|cyan)-(?:50|[1-9]00|950)(?![0-9])/;
const statusActiveClass = /\bstatus-active(?:-dim)?\b(?!-)/;
const statusActiveKey = /^statusActive(?:Dim)?$/;

/** Blue violation message for string literals; allows `status-active*` when `statusMap` is true. */
export function blueStringViolation(text, statusMap) {
  if (blueUtility.test(text)) {
    return "Blue only means in progress (0008): take colors from semantic tokens, not blue / sky / cyan palette classes.";
  }
  if (!statusMap && statusActiveClass.test(text)) {
    return "Blue only means in progress (0008): `status-active` comes from the status badge map (statusTone / StatusDot), not used directly.";
  }
  return null;
}

/** Blue violation message for identifiers (mobile palette key `statusActive`). */
export function blueIdentifierViolation(name, statusMap) {
  if (statusMap || !statusActiveKey.test(name)) return null;
  return "Blue only means in progress (0008): `statusActive` comes from statusColor(status), not read directly.";
}

const blueRule = {
  meta: { schema: [], messages: { blue: "{{reason}}" } },
  create(context) {
    if (!designRuleScope(context.cwd, context.filename)) return {};
    const statusMap = STATUS_MAP_FILES.has(repoPath(context.cwd, context.filename));
    const report = (node, reason) => {
      if (reason) context.report({ node, messageId: "blue", data: { reason } });
    };
    return {
      Literal(node) {
        if (typeof node.value !== "string") return;
        if (node.parent?.type === "ImportDeclaration") return;
        report(node, blueStringViolation(node.value, statusMap));
        report(node, blueIdentifierViolation(node.value, statusMap));
      },
      TemplateElement: (node) =>
        report(node, blueStringViolation(node.value?.cooked ?? "", statusMap)),
      Identifier: (node) => report(node, blueIdentifierViolation(node.name, statusMap)),
    };
  },
};

// ---------------------------------------------------------------- no-unread-dot

const smallSize = /(?:^|\s)(?:size|h|w)-(?:0\.5|1|1\.5|2|2\.5|3|\[(?:[1-9]|10)px\])(?=\s|$)/;
const filled = /(?:^|\s)bg-(?!transparent\b|none\b)[a-z]/;

/** Class name represents a colored small dot: `rounded-capsule` + filled color + small size (<=12px). */
export function isDotClass(text) {
  return /(?:^|\s)rounded-capsule(?=\s|$)/.test(text) && filled.test(text) && smallSize.test(text);
}

/** Condition expression refers to "unread": `unread*` identifiers, `!x.read` / `!isRead`, `unreadCount > 0`, etc. */
export function mentionsUnread(node) {
  return some(node, (current) => {
    const name = nameOf(current);
    if (name !== undefined && /unread/i.test(name)) return true;
    if (current.type === "UnaryExpression" && current.operator === "!") {
      const target = nameOf(current.argument);
      return target !== undefined && /^(?:read|isRead|seen|isSeen)$/.test(target);
    }
    return false;
  });
}

function jsxAttribute(element, name) {
  return element.openingElement.attributes.find(
    (attribute) => attribute.type === "JSXAttribute" && attribute.name?.name === name,
  );
}

/** JSX element is a dot: dot class name or a `*Dot` / `*Badge` component. */
function isDotElement(element) {
  const name = nameOf(element.openingElement.name) ?? "";
  if (/(?:Dot|Badge)$/.test(name)) return true;
  const className = jsxAttribute(element, "className");
  return className !== undefined && strings(className.value).some(isDotClass);
}

/**
 * The one unread mark that is a dot (design decision 0238): in the list of a Bot's conversations,
 * and at the word `Conversations`, a conversation that was answered and not opened since has the
 * dot of Done. Only this file of each client may draw it, and only as `<StatusDot status="done" />`.
 */
export const CONVERSATION_UNREAD_MARK_FILES = [
  "apps/web/src/features/bots/bot-conversation-unread-mark.tsx",
  "apps/mobile/src/bots/bot-conversation-unread-mark.tsx",
];

function isDoneStatusDot(element) {
  if (nameOf(element.openingElement.name) !== "StatusDot") return false;
  const status = jsxAttribute(element, "status");
  return status?.value?.type === "Literal" && status.value.value === "done";
}

const unreadDotRule = {
  meta: {
    schema: [],
    messages: {
      dot: "Unread is shown by a bold title (0009), not a colored dot or badge.",
    },
  },
  create(context) {
    if (!designRuleScope(context.cwd, context.filename)) return {};
    const conversationMark = CONVERSATION_UNREAD_MARK_FILES.includes(
      repoPath(context.cwd, context.filename),
    );
    return {
      JSXElement(node) {
        if (!isDotElement(node)) return;
        if (conversationMark && isDoneStatusDot(node)) return;
        const ownCondition = node.openingElement.attributes.some(
          (attribute) => attribute.type === "JSXAttribute" && mentionsUnread(attribute.value),
        );
        if (ownCondition || guardingTests(node).some(mentionsUnread)) {
          context.report({ node: node.openingElement, messageId: "dot" });
        }
      },
    };
  },
};

// ---------------------------------------------------------------- no-dim-unfocused-pane

const opacityClass = /(?:^|\s)opacity-(?:\d+|\[[^\]]+\])(?=\s|$)/;
const focusVariantOpacity = /(?:^|\s)[^\s]*(?:data|aria)-\[[^\]]*focus[^\]]*\][^\s]*:opacity-/;

/** Class name dims opacity via a focus data-attribute variant (`data-[focused=false]:opacity-60`). */
export function focusVariantDim(text) {
  return focusVariantOpacity.test(text);
}

/** Condition refers to focus: `focused`, `isFocused`, `pane.focus`, etc. (excluding interactive states like `focusVisible`). */
export function mentionsFocus(node) {
  return some(node, (current) => {
    const name = nameOf(current);
    return name !== undefined && /focus/i.test(name) && !/visible|within|ring/i.test(name);
  });
}

function propertyName(property) {
  if (property.computed) return undefined;
  if (property.key.type === "Identifier") return property.key.name;
  return typeof property.key.value === "string" ? property.key.value : undefined;
}

/** Branch applies opacity via an `opacity-*` class name or a style object's `opacity` property. */
function appliesOpacity(node) {
  if (strings(node).some((text) => opacityClass.test(text))) return true;
  return some(
    node,
    (current) => current.type === "Property" && propertyName(current) === "opacity",
  );
}

const dimUnfocusedRule = {
  meta: {
    schema: [],
    messages: {
      dim: "Unfocused pane content keeps full opacity (0023); focus is shown by surface and elevation.",
    },
  },
  create(context) {
    if (!designRuleScope(context.cwd, context.filename)) return {};
    const report = (node) => context.report({ node, messageId: "dim" });
    function checkBranch(test, branch, node) {
      if (mentionsFocus(test) && appliesOpacity(branch)) report(node);
    }
    return {
      Literal(node) {
        if (typeof node.value === "string" && focusVariantDim(node.value)) report(node);
      },
      TemplateElement(node) {
        if (focusVariantDim(node.value?.cooked ?? "")) report(node);
      },
      LogicalExpression(node) {
        if (node.operator === "&&") checkBranch(node.left, node.right, node);
      },
      ConditionalExpression(node) {
        if (!mentionsFocus(node.test)) return;
        if (appliesOpacity(node.consequent) || appliesOpacity(node.alternate)) report(node);
      },
      Property(node) {
        // Style `opacity: focused ? 1 : 0.6`, as well as `cn({ "opacity-60": !focused })`.
        const key = propertyName(node);
        if (key === "opacity") {
          if (mentionsFocus(node.value)) report(node);
          return;
        }
        if (key !== undefined && opacityClass.test(key)) checkBranch(node.value, node.key, node);
      },
    };
  },
};

// ---------------------------------------------------------------- no-emoji-icon

/** Symbol glyphs used as icons; keycap glyphs (⏎ ⌘ ⇧ ⌥ ⇥ ⌄) are excluded. */
const ICON_SYMBOLS = /[✓✕✗✘]/u;
const pictographic = /\p{Extended_Pictographic}/u;
/** Typographic symbols © ® ™ belong to Extended_Pictographic, but are not icons. */
const typographic = /[©®™]/gu;
/** Naming for user content data (reaction tables, emoji pickers): emoji here are content, not icons. */
const USER_CONTENT_NAME = /emoji|reaction/i;

/** Whether the string contains an emoji or an icon symbol glyph. */
export function hasIconGlyph(text) {
  const value = String(text).replace(typographic, "");
  return pictographic.test(value) || ICON_SYMBOLS.test(value);
}

function ownerName(node) {
  if (node.type === "Property") return propertyName(node);
  if (node.type === "VariableDeclarator") return nameOf(node.id);
  if (node.type === "JSXAttribute") return node.name?.name;
  if (node.type === "PropertyDefinition") return nameOf(node.key);
  // `namedReactions["👍"]`: judge by the indexed object name.
  if (node.type === "MemberExpression" && node.computed) return nameOf(node.object);
  return undefined;
}

/** Literal nested under an `emoji` / `reaction`-named property, variable, JSX attribute, or indexed object (walking outward to function boundaries). */
export function isUserContent(node) {
  let current = node.parent;
  while (current && !FUNCTION_TYPES.has(current.type)) {
    const name = ownerName(current);
    if (name !== undefined && USER_CONTENT_NAME.test(name)) return true;
    current = current.parent;
  }
  return false;
}

const emojiIconRule = {
  meta: {
    schema: [],
    messages: {
      glyph:
        "Icons are inline stroke SVGs (0019), not emoji or symbol glyphs; user content goes under an `emoji` / `reaction` name.",
    },
  },
  create(context) {
    if (!designRuleScope(context.cwd, context.filename)) return {};
    function check(node, text) {
      if (hasIconGlyph(text) && !isUserContent(node)) {
        context.report({ node, messageId: "glyph" });
      }
    }
    return {
      JSXText: (node) => check(node, node.value),
      Literal(node) {
        if (typeof node.value !== "string") return;
        if (node.parent?.type === "Property" && node.parent.key === node) {
          // When a key is an emoji in a reaction map (`{ "👍": "thumbs up" }`), inspect its parent object.
          check(node.parent, node.value);
          return;
        }
        check(node, node.value);
      },
      TemplateElement: (node) => check(node, node.value?.cooked ?? ""),
    };
  },
};

export const designDecisionRules = {
  "blue-in-progress-only": blueRule,
  "no-unread-dot": unreadDotRule,
  "no-dim-unfocused-pane": dimUnfocusedRule,
  "no-emoji-icon": emojiIconRule,
};

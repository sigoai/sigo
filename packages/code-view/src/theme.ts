import type { ThemeRegistration } from "@shikijs/core/types";

/** Canonical semantic syntax token roles matching `--syntax-*` tokens in `@sigo/design-tokens`. */
export const SYNTAX_TOKEN_ROLES = [
  "plain",
  "comment",
  "keyword",
  "string",
  "number",
  "function",
  "type",
  "variable",
  "operator",
  "tag",
  "attribute",
] as const;

export type SyntaxTokenRole = (typeof SYNTAX_TOKEN_ROLES)[number];

export const SIGO_SHIKI_THEME_NAME = "sigo-css-variables";

const ROLE_LOOKUP: ReadonlyMap<string, SyntaxTokenRole> = new Map(
  SYNTAX_TOKEN_ROLES.map((role) => [`var(--syntax-${role})`, role]),
);

/** Map a semantic syntax token role to its CSS variable value (`var(--syntax-<role>)`). */
export function syntaxCssVar(role: SyntaxTokenRole): string {
  return `var(--syntax-${role})`;
}

/** Parse a Shiki token color emitted by the Sigo CSS-variables theme back into a `SyntaxTokenRole`. */
export function syntaxTokenRoleFromColor(color: string | undefined): SyntaxTokenRole {
  if (!color) return "plain";
  return ROLE_LOOKUP.get(color.trim()) ?? "plain";
}

/**
 * Create the Sigo Shiki CSS-variables theme (ADR-0039).
 * Every color references a `--syntax-*` variable defined in `@sigo/design-tokens`;
 * no Shiki built-in color theme or hex literal is bundled.
 */
export function createSigoCssVariablesTheme(): ThemeRegistration {
  return {
    name: SIGO_SHIKI_THEME_NAME,
    fg: syntaxCssVar("plain"),
    bg: "transparent",
    tokenColors: [
      {
        scope: [
          "comment",
          "punctuation.definition.comment",
          "string.comment",
          "meta.embedded.block.comment",
        ],
        settings: {
          foreground: syntaxCssVar("comment"),
          fontStyle: "italic",
        },
      },
      {
        scope: [
          "keyword",
          "storage",
          "storage.type",
          "storage.modifier",
          "keyword.control",
          "keyword.operator.new",
          "keyword.operator.expression",
          "keyword.operator.typeof",
          "keyword.operator.instanceof",
          "keyword.other",
          "meta.directive",
        ],
        settings: {
          foreground: syntaxCssVar("keyword"),
        },
      },
      {
        scope: [
          "string",
          "string.quoted",
          "string.template",
          "punctuation.definition.string",
          "markup.inline.raw.string",
          "meta.embedded.assembly",
        ],
        settings: {
          foreground: syntaxCssVar("string"),
        },
      },
      {
        scope: [
          "constant.numeric",
          "constant.language",
          "constant.other",
          "constant.character",
          "support.constant",
          "variable.language",
        ],
        settings: {
          foreground: syntaxCssVar("number"),
        },
      },
      {
        scope: [
          "entity.name.function",
          "meta.function-call",
          "support.function",
          "variable.function",
          "entity.name.method",
          "meta.method-call",
        ],
        settings: {
          foreground: syntaxCssVar("function"),
        },
      },
      {
        scope: [
          "entity.name.type",
          "entity.name.class",
          "entity.name.interface",
          "entity.name.namespace",
          "entity.name.struct",
          "entity.name.enum",
          "entity.other.inherited-class",
          "support.type",
          "support.class",
          "support.class.component",
        ],
        settings: {
          foreground: syntaxCssVar("type"),
        },
      },
      {
        scope: [
          "variable",
          "variable.other",
          "variable.parameter",
          "meta.definition.variable",
          "meta.object-literal.key",
          "support.variable",
        ],
        settings: {
          foreground: syntaxCssVar("variable"),
        },
      },
      {
        scope: [
          "keyword.operator",
          "punctuation",
          "punctuation.separator",
          "punctuation.terminator",
          "punctuation.accessor",
          "meta.brace",
        ],
        settings: {
          foreground: syntaxCssVar("operator"),
        },
      },
      {
        scope: [
          "entity.name.tag",
          "support.type.property-name.json",
          "markup.heading",
          "entity.name.section",
          "string.regexp",
          "constant.character.escape",
          "markup.deleted",
        ],
        settings: {
          foreground: syntaxCssVar("tag"),
        },
      },
      {
        scope: [
          "entity.other.attribute-name",
          "meta.decorator",
          "entity.name.decorator",
          "support.type.property-name.css",
          "markup.bold",
          "markup.italic",
          "markup.inserted",
        ],
        settings: {
          foreground: syntaxCssVar("attribute"),
        },
      },
    ],
  };
}

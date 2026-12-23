// Checks for docs/design/rules/answering.md: every state of every board is expanded and read the way a person sees it,
// so a rule holds on a page board as well as on the component board it mounts.
import {
  attr,
  childrenOf,
  isElement,
  isText,
  parseBoard,
  type ChildNode,
  type Element,
} from "../board-source.ts";
import { RenderError, boardLoader, renderBoard } from "../render.ts";
import { FIXED_THEME, renderStates } from "../shots.ts";
import { isSelected, type DesignCheck, type DesignContext } from "./types.ts";

export const ANSWER_RULES_PATH = "docs/design/rules/answering.md";

const COMMAND_RETURN = "⌘⏎";
const OPTION_GROUPS = new Set(["Options", "Quick options", "Quick replies"]);
const CUT_TEXT = /text-overflow\s*:\s*ellipsis|line-clamp\s*:/i;
/** A state without any of these cannot break a rule here, so its HTML is not parsed. */
const RELEVANT = /⌘⏎|guardrail|aria-label="(?:Options|Quick options|Quick replies)"/i;

function textOf(node: ChildNode): string {
  if (isText(node)) return node.value;
  return childrenOf(node).map(textOf).join("");
}

function descendants(element: Element, found: Element[] = []): Element[] {
  for (const child of childrenOf(element)) {
    if (!isElement(child)) continue;
    found.push(child);
    descendants(child, found);
  }
  return found;
}

const isCard = (element: Element) => element.tagName === "section" || element.tagName === "article";

/** The innermost cards that say `Guardrail`: a page or a list around them is not the card itself. */
function guardrailCards(elements: Element[]): Element[] {
  const saying = elements.filter(
    (element) => isCard(element) && /guardrail/i.test(textOf(element)),
  );
  return saying.filter((card) => !descendants(card).some((inner) => saying.includes(inner)));
}

function fillOf(element: Element): string {
  const styles = attr(element, "style") ?? "";
  return /background(?:-color)?\s*:\s*([^;]+)/i.exec(styles)?.[1]?.trim() ?? "";
}

type AnswerRule = { name: string; problems: (elements: Element[]) => string[] };

/** A2: an option shows all its words. */
const wholeOption: AnswerRule = {
  name: "answer-whole-option",
  problems: (elements) =>
    elements
      .filter((element) => OPTION_GROUPS.has(attr(element, "aria-label") ?? ""))
      .flatMap((group) => descendants(group))
      .filter((element) => CUT_TEXT.test(attr(element, "style") ?? ""))
      .map((element) => `cuts the option “${textOf(element).trim()}”: let it wrap (rule A2)`),
};

/** A5: options are the agent's, in its order, so none looks like advice. */
const equalOptions: AnswerRule = {
  name: "answer-equal-options",
  problems: (elements) =>
    elements
      .filter((element) => OPTION_GROUPS.has(attr(element, "aria-label") ?? ""))
      .flatMap((group) => {
        const buttons = descendants(group).filter((element) => element.tagName === "button");
        const fills = buttons.map((button) => fillOf(button));
        return buttons
          .filter((_, index) => fills[index] !== fills.at(-1))
          .map(
            (button) =>
              `makes the option “${textOf(button).trim()}” stand out from the others: give all options one background (rule A5)`,
          );
      }),
};

/** A7: Command-Return belongs to one card, so a screen shows it once at most. */
const oneShortcut: AnswerRule = {
  name: "answer-one-shortcut",
  problems: (elements) => {
    const buttons = elements.filter(
      (element) => element.tagName === "button" && textOf(element).includes(COMMAND_RETURN),
    );
    if (buttons.length < 2) return [];
    const labels = buttons.map(
      (button) => `“${textOf(button).replace(COMMAND_RETURN, "").trim()}”`,
    );
    return [
      `shows ${COMMAND_RETURN} on ${labels.join(" and ")}: only the card with the keyboard focus has it (rule A7)`,
    ];
  },
};

/** A8: a guardrail has no number keys, and shows the action wherever it can be approved. */
const guardrail: AnswerRule = {
  name: "answer-guardrail",
  problems: (elements) =>
    guardrailCards(elements).flatMap((card) => {
      const inside = descendants(card);
      const buttons = inside.filter((element) => element.tagName === "button");
      const problems = buttons
        .filter((button) => descendants(button).some((part) => /^\s*[1-9]\s*$/.test(textOf(part))))
        .map(
          (button) =>
            `gives the guardrail button “${textOf(button).trim()}” a number key: approving takes a click or ${COMMAND_RETURN} (rule A8)`,
        );
      const canApprove = buttons.some((button) => /^\s*approve\b/i.test(textOf(button)));
      const showsAction =
        inside.some((element) => attr(element, "aria-label") === "Will run") ||
        /\bwill run\b/i.test(textOf(card));
      if (canApprove && !showsAction) {
        problems.push(
          "lets a guardrail be approved without showing the action: add it under “Will run” (rule A8)",
        );
      }
      return problems;
    }),
};

const ANSWER_RULES = [wholeOption, equalOptions, oneShortcut, guardrail];

/** Expands every board state once for all rules; one design:check run shares one context. */
const results = new WeakMap<DesignContext, Map<string, string[]>>();

function checkAnswers(context: DesignContext): Map<string, string[]> {
  const cached = results.get(context);
  if (cached) return cached;
  const { root, boards, selectedBoards, manifest } = context;
  const load = boardLoader(root);
  const found = new Map<string, string[]>(ANSWER_RULES.map((rule) => [rule.name, []]));
  const seen = new Set<string>();
  for (const board of boards) {
    if (!isSelected(board.name, selectedBoards)) continue;
    for (const shot of renderStates(board, manifest?.entries ?? [])) {
      // Themes change colors, not words: one per state is enough
      if (shot.theme !== FIXED_THEME && shot.theme !== board.themes[0]) continue;
      const state = shot.theme === FIXED_THEME ? shot.state : { ...shot.state, theme: shot.theme };
      let body: string;
      try {
        body = renderBoard(load, board.name, state).body;
      } catch (error) {
        // The render check reports it
        if (error instanceof RenderError) break;
        throw error;
      }
      if (!RELEVANT.test(body)) continue;
      const { elements } = parseBoard(body);
      for (const rule of ANSWER_RULES) {
        for (const problem of rule.problems(elements)) {
          const key = `${board.file} ${problem}`;
          if (seen.has(key)) continue;
          seen.add(key);
          found.get(rule.name)?.push(`${board.file} (${shot.file}) ${problem}`);
        }
      }
    }
  }
  results.set(context, found);
  return found;
}

export const ANSWER_CHECKS: DesignCheck[] = ANSWER_RULES.map(({ name }) => ({
  name,
  run: (context) => checkAnswers(context).get(name) ?? [],
}));

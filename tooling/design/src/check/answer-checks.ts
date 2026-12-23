// Checks for docs/design/rules/answering.md: every state of every board is expanded and read the way a person sees it,
// so a rule holds on a page board as well as on the component board it mounts.
import { attr, type Element } from "../board-source.ts";
import { descendants, textOf, type StateRule } from "./state-rule.ts";

export const ANSWER_RULES_PATH = "docs/design/rules/answering.md";

const COMMAND_RETURN = "⌘⏎";
const OPTION_GROUPS = new Set(["Options", "Quick options", "Quick replies"]);
const CUT_TEXT = /text-overflow\s*:\s*ellipsis|line-clamp\s*:/i;
/** A state without any of these cannot break a rule here, so its HTML is not parsed. */
const RELEVANT = /⌘⏎|guardrail|aria-label="(?:Options|Quick options|Quick replies)"/i;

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

/** A2: an option shows all its words. */
const wholeOption: StateRule = {
  relevant: RELEVANT,
  name: "answer-whole-option",
  problems: (elements) =>
    elements
      .filter((element) => OPTION_GROUPS.has(attr(element, "aria-label") ?? ""))
      .flatMap((group) => descendants(group))
      .filter((element) => CUT_TEXT.test(attr(element, "style") ?? ""))
      .map((element) => `cuts the option “${textOf(element).trim()}”: let it wrap (rule A2)`),
};

/** A5: options are the agent's, in its order, so none looks like advice. */
const equalOptions: StateRule = {
  relevant: RELEVANT,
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
const oneShortcut: StateRule = {
  relevant: RELEVANT,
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
const guardrail: StateRule = {
  relevant: RELEVANT,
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

export const ANSWER_RULES: StateRule[] = [wholeOption, equalOptions, oneShortcut, guardrail];

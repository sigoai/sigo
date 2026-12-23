// Rules about what a person sees: every state of every board is expanded once, and each rule reads the result,
// so a rule holds on a page board as well as on the component board it mounts.
import { parseBoard } from "../board-source.ts";
import { RenderError, boardLoader, renderBoard } from "../render.ts";
import { FIXED_THEME, renderStates } from "../shots.ts";
import { ANSWER_RULES } from "./answer-checks.ts";
import { isSelected, type DesignCheck, type DesignContext } from "./types.ts";
import { WORD_RULES } from "./word-checks.ts";

/** Results of all rules; one design:check run shares one context, so every state is expanded once. */
const results = new WeakMap<DesignContext, Map<string, string[]>>();

function checkStates(context: DesignContext): Map<string, string[]> {
  const cached = results.get(context);
  if (cached) return cached;
  const rules = [...ANSWER_RULES, ...WORD_RULES];
  const { root, boards, selectedBoards, manifest } = context;
  const load = boardLoader(root);
  const found = new Map<string, string[]>(rules.map((rule) => [rule.name, []]));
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
      const relevant = rules.filter((rule) => rule.relevant.test(body));
      if (relevant.length === 0) continue;
      const { elements } = parseBoard(body);
      for (const rule of relevant) {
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

const toCheck = ({ name }: { name: string }): DesignCheck => ({
  name,
  run: (context) => checkStates(context).get(name) ?? [],
});

export const ANSWER_CHECKS: DesignCheck[] = ANSWER_RULES.map(toCheck);
export const WORD_CHECKS: DesignCheck[] = WORD_RULES.map(toCheck);

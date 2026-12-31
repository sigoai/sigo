import { createMathPlugin } from "@streamdown/math";

import "katex/dist/katex.min.css";

/** Formulas of a reply. KaTeX is large, so `ReplyMarkdown` loads this file with the first formula it shows. */
export const math = createMathPlugin({ singleDollarTextMath: true });

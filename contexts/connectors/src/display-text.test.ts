import { readFileSync } from "node:fs";
import { join } from "node:path";

import { VECTORS_DIRECTORY } from "@sigo/golden-vectors/io";
import { expect, test } from "vitest";
import { z } from "zod";

import { revealHiddenCharacters } from "./contract.ts";

const vectors = z
  .object({
    hidden: z.array(z.object({ first: z.number(), last: z.number() })),
    examples: z.array(z.object({ text: z.string(), shown: z.string() })),
  })
  .parse(JSON.parse(readFileSync(join(VECTORS_DIRECTORY, "text/hidden-characters.json"), "utf8")));

test("reveals exactly the shared set of characters", () => {
  const wrong: string[] = [];
  for (let code = 0; code <= 0x10_ff_ff; code++) {
    if (code >= 0xd8_00 && code <= 0xdf_ff) continue;
    // After a letter that is not ASCII, the joiners are ordinary.
    const text = `\u{e9}${String.fromCodePoint(code)}`;
    const hidden = vectors.hidden.some(({ first, last }) => code >= first && code <= last);
    if ((revealHiddenCharacters(text) !== text) !== hidden) wrong.push(code.toString(16));
  }
  expect(wrong).toEqual([]);
});

test("shows hidden characters as code points and leaves the rest", () => {
  for (const { text, shown } of vectors.examples) expect(revealHiddenCharacters(text)).toBe(shown);
});

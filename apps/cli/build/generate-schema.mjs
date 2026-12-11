import { readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { cliOutputSchema } from "../src/contract.ts";

const target = new URL("../../../docs/cli-output.schema.json", import.meta.url);
const schema = z.toJSONSchema(cliOutputSchema);
if (process.argv.includes("--check")) {
  const published = JSON.parse(readFileSync(target, "utf8"));
  if (!isDeepStrictEqual(published, schema))
    throw new Error(
      "Run pnpm --filter @sigo/cli schema:generate to update the published output schema.",
    );
} else {
  writeFileSync(target, `${JSON.stringify(schema, null, 2)}\n`);
}

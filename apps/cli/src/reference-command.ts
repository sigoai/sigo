import { isAbsolute } from "node:path";
import type { Readable, Writable } from "node:stream";

import { autocomplete, isCancel } from "@clack/prompts";

import { CliFailure } from "./output.ts";
import { referenceUsage } from "./reference-grammar.ts";
import {
  resolveReference,
  type ReferenceCandidate,
  type ReferenceContext,
  type ReferenceLocation,
} from "./reference.ts";

interface PromptStreams {
  readonly stdin: Readable & { readonly isTTY?: boolean };
  readonly stderr: Writable & { readonly isTTY?: boolean };
}

export async function readReferenceContext(
  cwd = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<ReferenceContext> {
  const terminalAddress = env.HC_TERMINAL_ID;
  const socketPath = env.HC_TERMINAL_SOCKET;
  const pane =
    terminalAddress && socketPath && isAbsolute(socketPath)
      ? { terminalAddress, socketPath }
      : undefined;
  const { createReadOnlyGitRunner } = await import("@sigo/environment/server");
  const checkout = await createReadOnlyGitRunner().run(["rev-parse", "--show-toplevel"], cwd);
  return {
    ...(pane && { pane }),
    ...(checkout.ok && { checkoutDirectory: checkout.stdout.replace(/\n$/u, "") }),
  };
}

function fuzzyMatch(query: string, text: string): boolean {
  let index = 0;
  for (const character of query) {
    const next = text.indexOf(character, index);
    if (next === -1) return false;
    index = next + 1;
  }
  return true;
}

function candidateList(candidates: readonly ReferenceCandidate[]): string {
  return candidates
    .map(({ selector, label }) => `  ${selector}${label ? ` (${label})` : ""}`)
    .join("\n");
}

export async function requireReference({
  command,
  streams = process,
  ...request
}: Parameters<typeof resolveReference>[0] & {
  readonly command: string;
  readonly streams?: PromptStreams;
}): Promise<ReferenceLocation> {
  const result = resolveReference(request);
  const { kind, selector } = request;
  const subject = kind === "computer" ? "Computer" : kind === "target" ? "Remote machine" : kind;
  const next = `Run ${command} --help for the ${referenceUsage[kind]} reference format.`;
  switch (result.kind) {
    case "resolved":
      return result.location;
    case "invalid":
      throw new CliFailure(
        "usage",
        `Invalid ${subject} reference ${JSON.stringify(selector)}.`,
        next,
      );
    case "unmatched": {
      const resource =
        result.resource === "computer"
          ? "Computer"
          : result.resource === "target"
            ? "Remote machine"
            : result.resource;
      throw new CliFailure(
        "usage",
        `No ${resource} matches ${JSON.stringify(result.value)}.`,
        next,
      );
    }
    case "ambiguous":
      throw new CliFailure(
        "usage",
        `Reference ${JSON.stringify(selector)} is ambiguous. Matching candidates:\n${candidateList(result.candidates)}`,
        `Use a more specific reference. ${next}`,
      );
    case "missing": {
      if (!streams.stdin.isTTY || !streams.stderr.isTTY || !result.candidates.length) {
        throw new CliFailure("usage", `Specify a ${subject} reference.`, next);
      }
      const choice = await autocomplete({
        message: `Select a ${subject}`,
        options: result.candidates.map(({ selector, label }) => ({
          value: selector,
          label: label || selector,
          hint: label ? selector : "",
        })),
        input: streams.stdin,
        output: streams.stderr,
        filter(search, option) {
          const query = search.toLowerCase();
          return (
            fuzzyMatch(query, (option.label ?? "").toLowerCase()) ||
            fuzzyMatch(query, option.value.toLowerCase())
          );
        },
      });
      if (isCancel(choice)) throw new CliFailure("failed", "Selection canceled.", next);
      const selected = result.candidates.find(({ selector }) => selector === choice);
      if (selected) return selected.location;
      throw new CliFailure("usage", `Specify a ${subject} reference.`, next);
    }
  }
}

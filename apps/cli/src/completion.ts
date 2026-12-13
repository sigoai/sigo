import { homedir } from "node:os";
import { join } from "node:path";

import {
  cachedAgentsSchema,
  completionReceiptRevoked,
  localAgentCacheFile,
  readCliCache,
} from "@sigo/host-daemon/cli-cache";

import {
  activeCompletionScope,
  readCompletionComputers,
  readRemoteAgentNames,
  sameCompletionScope,
} from "./completion-cache.ts";
import type { CompletionShell } from "./completion-scripts.ts";
import { referenceControlCharacters, referencePart } from "./reference-grammar.ts";

export function cliStateDirectory() {
  return process.env.SIGO_STATE_DIR || join(homedir(), ".sigo");
}

interface Candidate {
  readonly value: string;
  readonly label: string;
}

type CompletionKind = "computer" | "task" | "agent";
const positionalCommands: Partial<Record<CompletionKind, readonly string[]>> = {
  computer: ["view", "connect", "update", "rename", "unlink"],
  task: ["view", "edit", "close", "comment"],
  agent: ["view", "reply", "stop", "wait"],
};
const valueOptions = new Set([
  "--computer",
  "--workspace",
  "--status",
  "--priority",
  "--owner",
  "--due-date",
  "--title",
  "--text",
  "--key",
  "--until",
  "--timeout",
]);

function target(words: readonly string[]) {
  const [noun, verb, ...operandsAndOptions] = words;
  const rest = noun === "inbox" ? words.slice(1) : operandsAndOptions;
  const acceptsComputer = ["inbox", "agent", "terminal", "space", "device", "devices"].some(
    (name) => noun === name,
  );
  let computer: string | undefined;
  let workspace: string | undefined;
  let operands = 0;
  let options = true;
  for (let index = 0; index < rest.length; index++) {
    const word = rest[index];
    if (word === undefined) break;
    if (word === "--") {
      options = false;
      continue;
    }
    if (options && word.startsWith("--")) {
      const equals = word.indexOf("=");
      const flag = equals === -1 ? word : word.slice(0, equals);
      if (!valueOptions.has(flag)) continue;
      const value = equals === -1 ? rest[++index] : word.slice(equals + 1);
      if (flag === "--computer" && value === undefined && acceptsComputer)
        return { kind: "computer" } as const;
      if (flag === "--computer") computer = value;
      if (flag === "--workspace") workspace = value;
      continue;
    }
    operands++;
  }
  if (operands !== 0 || !verb || (noun !== "computer" && noun !== "task" && noun !== "agent"))
    return;
  if (!positionalCommands[noun]?.includes(verb)) return;
  return { kind: noun, computer, workspace };
}

function selector(name: string, kind: "computer" | "agent"): string {
  const encoded = referencePart(name, kind === "agent" ? /[%:/.]/gu : /[%:/]/gu);
  // A leading dash would otherwise be parsed as an option.
  return encoded.startsWith("-") ? "%2D" + encoded.slice(1) : encoded;
}

function matches(value: string, prefix: string) {
  return value.toLowerCase().startsWith(prefix.toLowerCase());
}

function valid(candidate: Candidate) {
  return (
    candidate.value.trim().length > 0 && candidate.value.search(referenceControlCharacters) === -1
  );
}

async function candidates(
  request: NonNullable<ReturnType<typeof target>>,
  prefix: string,
): Promise<Candidate[]> {
  const { kind } = request;
  const state = cliStateDirectory();
  const localNames =
    kind === "agent"
      ? (readCliCache(state, localAgentCacheFile, cachedAgentsSchema)?.agents ?? []).map(
          ({ name }) => ({ value: selector(name, "agent"), label: name }),
        )
      : [];
  const fallback = kind === "agent" && !request.computer ? localNames : [];
  const scope = await activeCompletionScope(state);
  if (!scope) return fallback;
  if (completionReceiptRevoked(state, scope)) return fallback;

  let result: Candidate[];
  if (kind === "task") {
    const { readTaskCompletion } = await import("@sigo/host-daemon/cli-task-cache");
    result = readTaskCompletion(
      state,
      scope,
      prefix.toLowerCase(),
      request.workspace ?? process.env.SIGO_WORKSPACE,
    );
    return sameCompletionScope(state, scope) ? result : [];
  }
  const computers = readCompletionComputers(state, scope);
  if (kind === "computer") {
    const names = new Map<string, number>();
    for (const { name } of computers) {
      const folded = name.toLowerCase();
      names.set(folded, (names.get(folded) ?? 0) + 1);
    }
    result = computers.map(({ id, name }) => ({
      value: selector(names.get(name.toLowerCase()) === 1 ? name : id, "computer"),
      label: name,
    }));
  } else {
    const eligible =
      request.computer === undefined
        ? computers
        : computers.filter(
            ({ id, name }) =>
              request.computer === id || request.computer === selector(name, "computer"),
          );
    result = [
      ...(request.computer === undefined || eligible.some(({ local }) => local) ? localNames : []),
      ...eligible.flatMap((computer) =>
        readRemoteAgentNames(state, scope, computer).map(({ selector: value, name: label }) => ({
          value,
          label,
        })),
      ),
    ];
  }
  if (sameCompletionScope(state, scope)) return result;
  return fallback;
}

export async function runCompletion(args: readonly string[]): Promise<void> {
  const [shell, ...words] = args;
  const prefix = words.pop();
  if (prefix === undefined || prefix.length > 2_048 || !isCompletionShell(shell)) return;
  const request = target(words);
  if (!request) return;
  const seen = new Set<string>();
  const result = (await candidates(request, prefix))
    .filter(
      (candidate) =>
        valid(candidate) && (matches(candidate.value, prefix) || matches(candidate.label, prefix)),
    )
    .sort((first, second) =>
      first.value < second.value ? -1 : Number(first.value !== second.value),
    );
  const lines = [];
  for (const { value, label } of result) {
    if (seen.has(value)) continue;
    seen.add(value);
    lines.push(
      shell === "bash" ? value : value + "\t" + label.replaceAll(referenceControlCharacters, " "),
    );
    if (lines.length === 100) break;
  }
  if (lines.length) process.stdout.write(lines.join("\n") + "\n");
}

function isCompletionShell(shell: string | undefined): shell is CompletionShell {
  return shell === "bash" || shell === "zsh" || shell === "fish";
}

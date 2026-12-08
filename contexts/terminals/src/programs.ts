import { z } from "zod";

// Identify which program is running in a terminal: matches `resolve` in herdr-app `src/programs.rs` (SIGO tab labels align with herdr-app).
// Checks agent-reported `app` first, then the running argv; both resolve against the program table (built-in table overlaid with user programs.json).

// serde's Option treats null as omitted: accept null here too and normalize to omitted.
const entrySchema = z
  .object({
    name: z.string().nullish(),
    match: z.array(z.string()).nullish(),
  })
  .transform(({ name, match }) => ({
    ...(name != null && { name }),
    ...(match != null && { match }),
  }));

type ProgramEntry = { name?: string; match?: string[] };

/** Program table (shape of herdr-app `programs.json`); user-authored tables may omit fields or set null. */
export interface ProgramTable {
  shells?: string[] | null | undefined;
  interpreters?: string[] | null | undefined;
  programs?:
    | Record<string, { name?: string | null | undefined; match?: string[] | null | undefined }>
    | null
    | undefined;
}

interface ParsedProgramTable {
  shells: string[];
  interpreters: string[];
  programs: Record<string, ProgramEntry>;
}

/** Fields from the program table used to identify programs; unknown fields are stripped. */
export const programTableSchema: z.ZodType<ParsedProgramTable, ProgramTable> = z.object({
  shells: z
    .array(z.string())
    .nullish()
    .transform((list) => list ?? []),
  interpreters: z
    .array(z.string())
    .nullish()
    .transform((list) => list ?? []),
  programs: z
    .record(z.string(), entrySchema)
    .nullish()
    .transform((programs) => programs ?? {}),
});

const PROGRAM_TEXT_MAX = 256;

/** Program displayed in the UI for a terminal: table key, display name, and whether it was reported by an agent. */
export const terminalProgramSchema: z.ZodObject<{
  key: z.ZodString;
  name: z.ZodString;
  agent: z.ZodBoolean;
}> = z.object({
  key: z.string().max(PROGRAM_TEXT_MAX),
  name: z.string().max(PROGRAM_TEXT_MAX),
  agent: z.boolean(),
});

export type TerminalProgram = z.infer<typeof terminalProgramSchema>;

/**
 * Overlay the user's table onto the built-in table: shells and interpreters append, programs override entry-by-entry (matches herdr-app `programs::load`).
 * Falls back to the built-in table if the user table is invalid.
 */
export function mergeProgramTables(builtIn: ProgramTable, userTable: unknown): ProgramTable {
  const base = programTableSchema.parse(builtIn);
  const parsed = programTableSchema.safeParse(userTable);
  if (!parsed.success) return base;
  const programs: Record<string, ProgramEntry> = { ...base.programs };
  for (const [key, entry] of Object.entries(parsed.data.programs)) {
    const current = programs[key] ?? {};
    const name = entry.name ?? current.name;
    const match = entry.match?.length ? entry.match : current.match;
    programs[key] = { ...(name !== undefined && { name }), ...(match && { match }) };
  }
  return {
    shells: [...base.shells, ...parsed.data.shells],
    interpreters: [...base.interpreters, ...parsed.data.interpreters],
    programs,
  };
}

/** Executable basename: strip directory, leading `-` (login shell), and trailing `.exe` on Windows. */
function executableName(word: string): string {
  const last = word.split(/[/\\]/).pop() ?? word;
  const name = last.replace(/^-+/, "");
  return name.toLowerCase().endsWith(".exe") ? name.slice(0, -4) : name;
}

const PS_QUOTES = new Set(["'", "‘", "’", "‚", "‛"]);

/** Split `& 'prog' 'arg 1'` (PowerShell `-Command`) into words; returns undefined if it does not match this form. */
function powershellWords(line: string): string[] | undefined {
  if (!line.startsWith("& ")) return undefined;
  const chars = Array.from(line.slice(2));
  const words: string[] = [];
  let index = 0;
  while (index < chars.length) {
    const char = chars[index++] ?? "";
    if (char === " ") continue;
    if (!PS_QUOTES.has(char)) return undefined;
    let word = "";
    while (index < chars.length) {
      const next = chars[index++] ?? "";
      if (PS_QUOTES.has(next)) {
        const following = chars[index];
        if (following !== undefined && PS_QUOTES.has(following)) {
          word += following;
          index++;
          continue;
        }
        break;
      }
      word += next;
    }
    words.push(word);
  }
  return words;
}

interface CompiledTable {
  shells: string[];
  interpreters: string[];
  /** Sorted by key to match herdr-app's BTreeMap iteration order. */
  programs: [string, ProgramEntry][];
}

function findEntry(table: CompiledTable, name: string): [string, ProgramEntry] | undefined {
  const lower = name.toLowerCase();
  const byKey = table.programs.find(([key]) => key === name || key.toLowerCase() === lower);
  const byMatch = table.programs.find(([, entry]) =>
    (entry.match ?? []).some((alias) => alias === name || alias.toLowerCase() === lower),
  );
  // Explicit key wins, except generic `agent` yields to aliases (Cursor's CLI process is literally named `agent`).
  if (byKey && byMatch && byKey[0] === "agent") return byMatch;
  return byKey ?? byMatch;
}

function programShown(
  key: string,
  entry: ProgramEntry | undefined,
  agent: boolean,
  name?: string,
): TerminalProgram {
  // Both agent-reported app and command names are external input: truncate to wire field limits so one terminal cannot fail directory parsing.
  const shownName = name ?? entry?.name ?? key;
  return { key: key.slice(0, PROGRAM_TEXT_MAX), name: shownName.slice(0, PROGRAM_TEXT_MAX), agent };
}

function namedEntry(table: CompiledTable, key: string): ProgramEntry | undefined {
  return table.programs.find(([name]) => name === key)?.[1];
}

const SHELL_WRAPPERS = new Set([
  "command $argv[2..]; exec $argv[1] -i",
  "command $argv[2..]; exec $argv[1] -li",
]);
const SCRIPT_SUFFIXES = [".js", ".mjs", ".cjs", ".ts", ".py", ".rb"];

function resolve(
  table: CompiledTable,
  app: string | undefined,
  argv: readonly string[],
): TerminalProgram {
  if (app) {
    const found = findEntry(table, app);
    return found
      ? programShown(found[0], found[1], true)
      : programShown("agent", namedEntry(table, "agent"), true, app);
  }
  const isShell = (word: string) => table.shells.includes(executableName(word));
  const [first = "", flag = "", script = "", command = ""] = argv;
  // herdr-app launches commands inside the user's shell: `zsh -ic '"$@"; exec "$0" -i' zsh <cmd>...`, or fish's form.
  if (
    argv.length > 4 &&
    isShell(first) &&
    flag.startsWith("-") &&
    flag.endsWith("c") &&
    (script.includes('"$@"') || SHELL_WRAPPERS.has(script))
  )
    return resolve(table, undefined, argv.slice(4));
  // Windows: `pwsh -NoExit -Command "& 'codex' ..."`.
  if (argv.length === 4 && isShell(first) && flag === "-NoExit" && script === "-Command") {
    const words = powershellWords(command);
    if (words) return resolve(table, undefined, words);
  }
  if (argv.length === 0) return programShown("shell", namedEntry(table, "shell"), false);
  const program = executableName(first);
  // `node .../vite.js dev`, `npx vite`, `uv run pytest`: show the invoked program when recognized.
  if (table.interpreters.includes(program)) {
    for (const arg of argv.slice(1)) {
      if (arg.startsWith("-")) continue;
      const name = executableName(arg);
      const suffix = SCRIPT_SUFFIXES.find((ending) => name.endsWith(ending));
      const stem = suffix ? name.slice(0, -suffix.length) : name;
      const found = findEntry(table, stem);
      if (found && !table.interpreters.includes(found[0]))
        return programShown(found[0], found[1], false);
    }
  }
  const found = findEntry(table, program);
  if (found) return programShown(found[0], found[1], false);
  if (table.shells.includes(program))
    return programShown("shell", namedEntry(table, "shell"), false, program);
  return programShown("program", namedEntry(table, "program"), false, program);
}

/** Resolve a terminal's UI program given agent-reported `app` (null if absent) and running argv. */
export type ProgramResolver = (
  app: string | null | undefined,
  argv: readonly string[],
) => TerminalProgram;

/**
 * Identify a terminal's program against the table: use agent-reported `app` if present, otherwise running argv (caller passes foreground process argv,
 * falling back to the launch command). Parses the table once and returns a reusable resolver.
 */
export function programResolver(table: ProgramTable): ProgramResolver {
  const parsed = programTableSchema.parse(table);
  const compiled: CompiledTable = {
    shells: parsed.shells,
    interpreters: parsed.interpreters,
    programs: Object.entries(parsed.programs).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  };
  return (app, argv) => resolve(compiled, app || undefined, argv);
}

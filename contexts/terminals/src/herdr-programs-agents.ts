import type { ProgramTable } from "./programs.ts";

export type HerdrProgramEntries = NonNullable<ProgramTable["programs"]>;

export const HERDR_PROGRAM_AGENTS: HerdrProgramEntries = {
  claude: {
    name: "Claude Code",
    match: ["claude-code"],
  },
  codex: {
    name: "Codex",
  },
  pi: {
    name: "Pi",
  },
  pig: {
    name: "PiG",
  },
  opencode: {
    name: "OpenCode",
  },
  cursor: {
    name: "Cursor",
    match: ["agent", "cursor-agent"],
  },
  copilot: {
    name: "Copilot",
    match: ["github-copilot"],
  },
  amp: {
    name: "Amp",
  },
  grok: {
    name: "Grok",
    match: ["grok-build"],
  },
  "dsh-tui": {
    name: "DeepSeek Harness",
  },
  goose: {
    name: "goose",
  },
  antigravity: {
    name: "Antigravity",
    match: ["agy"],
  },
  kimi: {
    name: "Kimi",
    match: ["kimi-code", "kimicodecli"],
  },
  kiro: {
    name: "Kiro",
    match: ["kiro-cli"],
  },
  hermes: {
    name: "Hermes",
  },
  mastracode: {
    name: "Mastra Code",
  },
  qoder: {
    name: "Qoder",
    match: ["qodercli"],
  },
  muse: {
    name: "Muse",
  },
  crush: {
    name: "Crush",
  },
  "command-code": {
    name: "Command Code",
  },
  "prime-agent": {
    name: "Prime",
  },
  gemini: {
    name: "Gemini",
  },
  ollama: {
    name: "Ollama",
  },
  omp: {
    name: "oh-my-pi",
    match: ["oh-my-pi"],
  },
  agent: {
    name: "Agent",
  },
  shell: {
    name: "Shell",
  },
  program: {
    name: "Program",
  },
};

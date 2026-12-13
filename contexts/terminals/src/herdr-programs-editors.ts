import type { ProgramTable } from "./programs.ts";

export type HerdrProgramEntries = NonNullable<ProgramTable["programs"]>;

export const HERDR_PROGRAM_EDITORS: HerdrProgramEntries = {
  vim: {
    name: "Vim",
    match: ["vi", "view"],
  },
  nvim: {
    name: "Neovim",
  },
  hx: {
    name: "Helix",
    match: ["helix"],
  },
  emacs: {
    name: "Emacs",
  },
  nano: {
    name: "nano",
  },
  less: {
    name: "Pager",
    match: ["more", "man", "bat"],
  },
  lazygit: {
    name: "Git Changes",
    match: ["gitui", "tig"],
  },
  git: {
    name: "Git",
  },
  gh: {
    name: "GitHub",
  },
  glab: {
    name: "GitLab",
  },
  htop: {
    name: "Activity",
    match: ["btop", "top", "btm", "glances"],
  },
  ssh: {
    name: "SSH",
    match: ["mosh", "et"],
  },
  tmux: {
    name: "tmux",
    match: ["zellij", "screen"],
  },
};

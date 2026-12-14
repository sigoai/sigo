import type { ProgramTable } from "./programs.ts";

export type HerdrProgramEntries = NonNullable<ProgramTable["programs"]>;

export const HERDR_PROGRAM_TOOLS: HerdrProgramEntries = {
  rg: {
    name: "Search",
    match: ["grep", "fzf", "fd", "find"],
  },
  curl: {
    name: "curl",
    match: ["wget", "http", "httpie", "xh"],
  },
  ffmpeg: {
    name: "FFmpeg",
  },
  make: {
    name: "Make",
    match: ["just", "ninja"],
  },
  cmake: {
    name: "CMake",
  },
  jupyter: {
    name: "Jupyter",
  },
};

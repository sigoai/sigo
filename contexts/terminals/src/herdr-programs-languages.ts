import type { ProgramTable } from "./programs.ts";

export type HerdrProgramEntries = NonNullable<ProgramTable["programs"]>;

export const HERDR_PROGRAM_LANGUAGES: HerdrProgramEntries = {
  node: {
    name: "Node",
  },
  bun: {
    name: "Bun",
    match: ["bunx"],
  },
  deno: {
    name: "Deno",
  },
  python: {
    name: "Python",
    match: ["python3", "ipython", "pip", "pip3"],
  },
  uv: {
    name: "uv",
    match: ["uvx"],
  },
  poetry: {
    name: "Poetry",
  },
  ruby: {
    name: "Ruby",
    match: ["irb", "bundle", "gem", "rails"],
  },
  go: {
    name: "Go",
  },
  cargo: {
    name: "Cargo",
    match: ["rustc", "rustup"],
  },
  java: {
    name: "Java",
    match: ["javac", "jshell"],
  },
  gradle: {
    name: "Gradle",
    match: ["gradlew"],
  },
  mvn: {
    name: "Maven",
    match: ["mvnw"],
  },
  dotnet: {
    name: ".NET",
  },
  php: {
    name: "PHP",
    match: ["artisan"],
  },
  composer: {
    name: "Composer",
  },
  iex: {
    name: "Elixir",
    match: ["elixir", "mix"],
  },
  erl: {
    name: "Erlang",
  },
  ghci: {
    name: "Haskell",
    match: ["ghc", "stack", "cabal"],
  },
  ocaml: {
    name: "OCaml",
    match: ["utop", "dune", "opam"],
  },
  zig: {
    name: "Zig",
  },
  swift: {
    name: "Swift",
  },
  kotlin: {
    name: "Kotlin",
    match: ["kotlinc"],
  },
  scala: {
    name: "Scala",
    match: ["sbt"],
  },
  lua: {
    name: "Lua",
    match: ["luajit"],
  },
  perl: {
    name: "Perl",
  },
  R: {
    name: "R",
    match: ["Rscript"],
  },
  julia: {
    name: "Julia",
  },
  dart: {
    name: "Dart",
  },
  flutter: {
    name: "Flutter",
  },
};

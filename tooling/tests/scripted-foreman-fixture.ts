import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

// The fake agent and the fake Bot brain of the Rust test bench, for a real Host daemon that a browser follows.
// `fakes.py` finds its scripts in the folder above its own, so both live in the root of one test.
const FAKES = fileURLToPath(
  new URL("../../crates/sigo-bots/tests/test_bench/fakes.py", import.meta.url),
);
/** Every agent Sigo knows, so that a login shell never finds a real one first. */
const AGENTS = ["claude", "codex", "agy", "antigravity", "opencode"];

const eventSchema = z.looseObject({ event: z.string() });

/** What one fake was told to do, and what it did. */
export interface FakeScript {
  readonly events: (event: string) => readonly z.infer<typeof eventSchema>[];
  /** Ends a `quiet` step. */
  readonly wake: () => void;
}

export interface ScriptedForeman {
  readonly coreSocket: string;
  /** For the Host daemon, in addition to what every test daemon gets. */
  readonly env: NodeJS.ProcessEnv;
  /** Scripts the next `claude` that starts. `fakes.py` lists the steps. */
  readonly nextAgent: (steps: readonly object[]) => FakeScript;
  /** Scripts the answer to the first prompt that contains `when`. */
  readonly brainReplies: (when: string, steps: readonly object[]) => FakeScript;
  /** A repository with one commit. */
  readonly repository: (name: string) => string;
  readonly stop: () => void;
}

/** Starts a `herdr-core` of its own in `root`, which is also the HOME of the Host daemon. */
export function startScriptedForeman(hc: string, root: string): ScriptedForeman {
  const bin = join(root, "bin");
  for (const folder of ["bin", "agent", "brain", "repos", "xdg"])
    mkdirSync(join(root, folder), { mode: 0o700 });
  for (const agent of AGENTS) {
    copyFileSync(FAKES, join(bin, agent));
    chmodSync(join(bin, agent), 0o755);
  }
  // A login shell can put the folders of the system in front again.
  for (const profile of [".profile", ".bash_profile", ".zprofile"])
    writeFileSync(join(root, profile), `export PATH="${bin}:$PATH"\n`);
  writeFileSync(
    join(root, ".gitconfig"),
    "[user]\n\tname = Sigo\n\temail = test@sigo.invalid\n[init]\n\tdefaultBranch = main\n",
  );
  const coreSocket = join(root, "core.sock");
  const env = {
    PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    SHELL: "/bin/bash",
    LANG: "C.UTF-8",
    XDG_RUNTIME_DIR: join(root, "xdg"),
    XDG_CONFIG_HOME: join(root, "xdg"),
    XDG_STATE_HOME: join(root, "xdg"),
    XDG_DATA_HOME: join(root, "xdg"),
    XDG_CACHE_HOME: join(root, "xdg"),
  };
  // Nothing of this process: the test can run inside a terminal of the person's own core.
  const coreEnv = { ...env, HOME: root, USER: "bench", HC_SOCKET: coreSocket };
  const core = (...args: string[]) =>
    execFileSync(hc, args, { env: coreEnv, cwd: root, encoding: "utf8", timeout: 10_000 });
  core("server", "start");

  let number = 0;
  function script(folder: "agent" | "brain", content: unknown): FakeScript {
    const base = join(root, folder, String((number += 1)).padStart(4, "0"));
    // A fake must not find half a script.
    writeFileSync(`${base}.new`, JSON.stringify(content));
    renameSync(`${base}.new`, `${base}.json`);
    return {
      events(event) {
        if (!existsSync(`${base}.jsonl`)) return [];
        return readFileSync(`${base}.jsonl`, "utf8")
          .split("\n")
          .slice(0, -1)
          .map((line) => eventSchema.parse(JSON.parse(line)))
          .filter((logged) => logged.event === event);
      },
      wake: () => writeFileSync(`${base}.wake`, ""),
    };
  }

  return {
    coreSocket,
    env,
    nextAgent: (steps) => script("agent", steps),
    brainReplies: (when, steps) => script("brain", { when, steps }),
    repository(name) {
      const path = join(root, "repos", name);
      mkdirSync(path);
      writeFileSync(join(path, "README.md"), `# ${name}\n`);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: path, env: coreEnv, stdio: "pipe" });
      git("init", "-q");
      git("add", "README.md");
      git("commit", "-q", "-m", "init");
      return path;
    },
    stop: () => void core("server", "stop"),
  };
}

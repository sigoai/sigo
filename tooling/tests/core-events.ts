// The event stream of an isolated core, as `hc events` prints it.
import { spawn } from "node:child_process";
import { once } from "node:events";

/** Collects what `hc events` prints about the isolated core, one JSON line per event. */
export function followCoreEvents(hc: string, env: NodeJS.ProcessEnv) {
  const child = spawn(hc, ["events", "--json"], { env, stdio: ["ignore", "pipe", "inherit"] });
  let printed = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    printed += chunk;
  });
  return {
    lines: () => printed.split("\n").filter(Boolean),
    running: () => child.exitCode === null && child.signalCode === null,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const stopped = once(child, "exit");
      child.kill();
      await stopped;
    },
  };
}

export const isSizeEvent = (line: string) => /"(?:type|event|kind)":\s*"size"/.test(line);

// Child-process helpers shared by the terminal comparison suites.
import { execFileSync, spawn } from "node:child_process";

export function sh(command: string, args: readonly string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync(command, [...args], {
    encoding: "utf8",
    ...(env && { env }),
  }).trim();
}

export function runAsync(
  command: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, [...args], {
      stdio: "inherit",
      ...(env && { env }),
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`命令退出码 ${code}: ${command} ${args.join(" ")}`));
    });
  });
}

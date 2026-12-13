import { spawn } from "node:child_process";
import { once } from "node:events";

export async function launchBrowser(url: string): Promise<boolean> {
  if (process.platform !== "darwin" && process.platform !== "linux") return false;
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  const processResult = spawn(command, [url], {
    stdio: "ignore",
    signal: AbortSignal.timeout(5000),
  });
  const [code] = await once(processResult, "exit").catch(() => [1]);
  return code === 0;
}

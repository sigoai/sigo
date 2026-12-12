import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

const exec = promisify(execFile);
const intentSchema = z.enum(["online", "offline", "removed"]);
const daemonStatusSchema = z.object({
  type: z.literal("daemon_service"),
  installed: z.boolean(),
  state: z.enum(["not_installed", "stopped", "starting", "running", "stopping", "failed"]),
});

export const computerServiceActionSchema = z.enum(["start", "stop", "uninstall"]);
export type ComputerServiceAction = z.infer<typeof computerServiceActionSchema>;
export type ComputerServiceIntent = z.infer<typeof intentSchema>;

/** Desktop's explicit user intent is private to this profile and service state directory. */
export async function computerServicePreferences(userData: string, stateDirectory: string) {
  const id = createHash("sha256").update(resolve(stateDirectory)).digest("hex").slice(0, 24);
  const file = join(userData, `computer-service-${id}.json`);
  const intent = await readFile(file, "utf8")
    .then((body) => intentSchema.parse(JSON.parse(body)))
    .catch((error: unknown) =>
      error instanceof Error && "code" in error && error.code === "ENOENT" ? "online" : "offline",
    );
  await mkdir(userData, { recursive: true });
  return {
    intent,
    persist(next: ComputerServiceIntent) {
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temporary, JSON.stringify(next), { flag: "wx", mode: 0o600 });
        renameSync(temporary, file);
      } finally {
        rmSync(temporary, { force: true });
      }
    },
  };
}

/** Invoke only the native registration for the same Service and state directory used to install. */
export async function changeComputerService(options: {
  executable: string;
  stateDirectory: string;
  service?: URL | undefined;
  action: ComputerServiceAction;
  signal: AbortSignal;
}): Promise<void> {
  const { executable, stateDirectory, service, action, signal } = options;
  const { stdout } = await exec(executable, ["daemon", action, "--json"], {
    signal,
    timeout: 45_000,
    env: {
      ...process.env,
      SIGO_STATE_DIR: stateDirectory,
      ...(service && { SIGO_SERVICE_ORIGIN: service.origin }),
    },
  });
  const result = daemonStatusSchema.parse(JSON.parse(stdout));
  if (
    (action === "uninstall" && (result.installed || result.state !== "not_installed")) ||
    (action === "stop" && result.state !== "stopped") ||
    (action === "start" && result.state !== "running" && result.state !== "starting")
  ) {
    throw new Error(`The native service did not complete ${action}.`);
  }
}

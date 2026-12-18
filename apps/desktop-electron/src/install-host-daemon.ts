import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

interface HostInstallOptions {
  executable: string;
  stateDirectory: string;
  service?: URL | undefined;
  signal: AbortSignal;
}

async function bundledRuntime(options: HostInstallOptions) {
  const { executable, stateDirectory, service, signal } = options;
  if (process.platform === "darwin") {
    try {
      const display = await exec(
        "/usr/bin/codesign",
        ["--display", "--verbose=2", process.execPath],
        { signal, timeout: 10_000 },
      );
      const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(display.stderr)?.[1];
      if (!team) throw new Error("Sigo Desktop must be signed by a Developer ID team.");
      const requirement = `identifier "sh.sigo.cli" and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "${team}"`;
      await exec(
        "/usr/bin/codesign",
        ["--verify", "--strict", "--check-notarization", `-R=${requirement}`, executable],
        { signal, timeout: 20_000 },
      );
    } catch {
      throw new Error("The bundled Sigo runtime could not be verified.");
    }
  }
  return (args: readonly string[]) =>
    exec(executable, args, {
      signal,
      timeout: 90_000,
      env: {
        ...process.env,
        SIGO_STATE_DIR: stateDirectory,
        ...(service && { SIGO_SERVICE_ORIGIN: service.origin }),
      },
    });
}

/** The bundled release seeds the shared runtime store before native registration. */
export async function installHostDaemon(options: HostInstallOptions): Promise<void> {
  try {
    const run = await bundledRuntime(options);
    await run(["update", "--bootstrap"]);
    await run(["daemon", "install"]);
  } catch {
    throw new Error("The Host daemon could not be installed. Run sigo daemon status for details.");
  }
}

export async function installSigoCommand(options: HostInstallOptions): Promise<void> {
  const run = await bundledRuntime(options);
  await run(["update", "--bootstrap", "--install-command"]);
}

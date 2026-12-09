import { lstat, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";

async function entries(path: string) {
  return readdir(path, { withFileTypes: true }).catch(() => []);
}

/**
 * Scan local cores: `herdr-core/*.sock` under XDG runtime dirs (plus `/run/user/<uid>` on Linux),
 * and `<name>/<name>.sock` inside the herdr-core state dir. When HC_SESSION is set, keep only matching sockets.
 * Does not read HC_SOCKET or saved selection; see `resolveCoreSource` for core resolution order.
 */
export async function scanLocalCoreSockets(): Promise<string[]> {
  if (process.platform === "win32") {
    const namespace = "\\\\.\\pipe\\";
    const user = (process.env.USERNAME ?? "").replace(/[^a-z0-9]/gi, "");
    const prefix = "herdr-core-" + user + "-";
    const session = process.env.HC_SESSION?.trim();
    const names = await readdir(namespace).catch(() => []);
    return names
      .filter((name) => {
        if (!name.toLowerCase().startsWith(prefix.toLowerCase())) return false;
        const suffix = name.slice(prefix.length);
        return (
          suffix.endsWith(".sock") &&
          !suffix.includes(".holder.") &&
          (!session || suffix.toLowerCase() === session.toLowerCase() + ".sock")
        );
      })
      .map((name) => namespace + name)
      .sort();
  }
  const uid = process.getuid?.();
  const runtimeRoots = [
    process.env.XDG_RUNTIME_DIR,
    process.platform === "linux" && uid !== undefined ? join("/run/user", String(uid)) : undefined,
  ].filter((path): path is string => Boolean(path && isAbsolute(path)));
  const stateHome = process.env.XDG_STATE_HOME;
  const state = join(
    stateHome && isAbsolute(stateHome) ? stateHome : join(homedir(), ".local", "state"),
    "herdr-core",
  );
  const discovered = await Promise.all(
    [...new Set(runtimeRoots.map((path) => join(path, "herdr-core")))].map(async (path) =>
      (await entries(path))
        .filter(
          (entry) =>
            entry.isSocket() && entry.name.endsWith(".sock") && !entry.name.includes(".holder."),
        )
        .map(({ name }) => join(path, name)),
    ),
  );
  const stateSockets = await Promise.all(
    (await entries(state))
      .filter((entry) => entry.isDirectory())
      .map(async ({ name }) => {
        const path = join(state, name, name + ".sock");
        return (await lstat(path).catch(() => undefined))?.isSocket() ? [path] : [];
      }),
  );
  const session = process.env.HC_SESSION;
  const paths = [...discovered.flat(), ...stateSockets.flat()].filter(
    (path) => !session || basename(path) === session + ".sock",
  );
  const resolved = await Promise.all(
    paths.map(async (path) => [await realpath(path).catch(() => path), path] as const),
  );
  const sockets = new Map<string, string>();
  for (const [identity, path] of resolved) {
    const known = sockets.get(identity);
    if (!known || path.length < known.length) sockets.set(identity, path);
  }
  return [...sockets.values()].sort();
}

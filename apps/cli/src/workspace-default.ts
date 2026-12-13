import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { assertPrivateStateDirectory } from "@sigo/sqlite-store";
import { workspaceIdSchema } from "@sigo/workspaces/contract";

function selectionPath(state: string, service: string, accountId: string): string {
  const scope = createHash("sha256")
    .update(JSON.stringify([service, accountId]))
    .digest("hex");
  return join(state, "workspace-defaults", scope);
}

function absent(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export async function readWorkspaceDefault(state: string, service: string, accountId: string) {
  const path = selectionPath(state, service, accountId);
  try {
    assertPrivateStateDirectory(dirname(path));
    const file = await lstat(path);
    if (!file.isFile() || file.uid !== process.getuid?.() || file.size > 256) return null;
    const value = workspaceIdSchema.safeParse((await readFile(path, "utf8")).trim());
    return value.success ? value.data : null;
  } catch (error) {
    if (!absent(error)) throw error;
    return null;
  }
}

export async function saveWorkspaceDefault(
  state: string,
  service: string,
  accountId: string,
  workspaceId: string,
): Promise<void> {
  const path = selectionPath(state, service, accountId);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  assertPrivateStateDirectory(dirname(path));
  const staging = `${path}.${randomUUID()}`;
  try {
    await writeFile(staging, workspaceId, { mode: 0o600, flag: "wx" });
    await rename(staging, path);
  } finally {
    await unlink(staging).catch((error: unknown) => {
      if (!absent(error)) throw error;
    });
  }
}

export async function forgetWorkspaceDefault(state: string, service: string, accountId: string) {
  const path = selectionPath(state, service, accountId);
  try {
    assertPrivateStateDirectory(dirname(path));
    await unlink(path);
  } catch (error) {
    if (!absent(error)) throw error;
  }
}

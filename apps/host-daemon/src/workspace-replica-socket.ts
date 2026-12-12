import { chmod, lstat, mkdir, unlink } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";

import { readJson, reject, send } from "./http-io.ts";
import { ensurePrivateSocketDirectory } from "./protocol-socket-path.ts";
import { workspaceReplicaSocket } from "./workspace-replica-client.ts";
import {
  workspaceReplicaPath,
  workspaceReplicaRequest,
  type WorkspaceReplicaReply,
  type WorkspaceReplicaRequest,
} from "./workspace-replica-contract.ts";

export async function serveWorkspaceReplica(
  stateDirectory: string,
  dispatch: (input: WorkspaceReplicaRequest) => Promise<WorkspaceReplicaReply>,
): Promise<() => Promise<void>> {
  const path = workspaceReplicaSocket(stateDirectory);
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  ensurePrivateSocketDirectory(directory);
  const previous = await lstat(path).catch((error: unknown) => {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  });
  if (previous) {
    if (!previous.isSocket() || previous.uid !== process.getuid?.())
      throw new Error("The Workspace replica endpoint must be an owned socket.");
    // This worker is started only while the Host daemon holds the instance lock.
    await unlink(path);
  }

  let ready = false;
  const server = createServer(async (request, response) => {
    if (!ready || request.method !== "POST" || request.url !== workspaceReplicaPath) {
      reject(response, 404, "not_found");
      return;
    }
    try {
      const parsed = workspaceReplicaRequest.safeParse(await readJson(request, 32 * 1024));
      if (!parsed.success) {
        reject(response, 400, "invalid_request");
        return;
      }
      send(response, 200, await dispatch(parsed.data));
    } catch {
      send(response, 200, {
        type: "error",
        code: "failed",
        message: "Could not access the local Workspace replica.",
      });
    }
  });

  async function stop() {
    ready = false;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  try {
    await new Promise<void>((resolve, rejectListen) => {
      server.once("error", rejectListen);
      server.listen(path, () => {
        server.off("error", rejectListen);
        resolve();
      });
    });
    await chmod(path, 0o600);
    ready = true;
  } catch (error) {
    await stop();
    throw error;
  }
  return stop;
}

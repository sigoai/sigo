import { request } from "node:http";
import { dirname } from "node:path";

import {
  ensurePrivateSocketDirectory,
  environmentSocketPath,
  verifyPrivateEnvironmentSocket,
} from "./protocol-socket-path.ts";
import {
  workspaceReplicaPath,
  workspaceReplicaReply,
  type WorkspaceReplicaReply,
  type WorkspaceReplicaRequest,
} from "./workspace-replica-contract.ts";

export function workspaceReplicaSocket(stateDirectory: string): string {
  return environmentSocketPath(stateDirectory, "workspace-replica");
}

export function isWorkspaceReplicaOffline(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ECONNREFUSED")
  );
}

export async function requestWorkspaceReplica(
  stateDirectory: string,
  input: WorkspaceReplicaRequest,
): Promise<WorkspaceReplicaReply> {
  const socketPath = workspaceReplicaSocket(stateDirectory);
  ensurePrivateSocketDirectory(dirname(socketPath));
  verifyPrivateEnvironmentSocket(socketPath);
  const body = JSON.stringify(input);
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        socketPath,
        path: workspaceReplicaPath,
        method: "POST",
        signal: AbortSignal.timeout(4000),
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
      },
      (response) => {
        response.setEncoding("utf8");
        let data = "";
        response.on("data", (chunk: string) => {
          data += chunk;
          if (data.length > 32 * 1024 * 1024)
            outgoing.destroy(new Error("Replica reply too large."));
        });
        response.once("error", reject);
        response.once("end", () => {
          try {
            const parsed: unknown = JSON.parse(data);
            resolve(workspaceReplicaReply.parse(parsed));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    outgoing.once("error", reject);
    outgoing.end(body);
  });
}

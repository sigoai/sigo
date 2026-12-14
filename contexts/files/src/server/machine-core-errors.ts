import { CoreRpcError } from "@sigo/environment/server";

import { isMachineUnavailableError } from "./machine-git-exec.ts";
import { FilesServiceError } from "./worktree-source.ts";

// Mapping core `file.read` RPC failures to stable Files errors (ADR-0038, SIGO-427).

export function mapCoreReadFileError(error: unknown): FilesServiceError | "not_text" {
  if (error instanceof FilesServiceError) return error;
  if (isMachineUnavailableError(error)) {
    return new FilesServiceError("unavailable", "Remote machine is disconnected.");
  }
  if (error instanceof CoreRpcError) {
    if (error.kind === "not_text") return "not_text";
    if (error.kind === "not_found") return new FilesServiceError("not_found", "File not found.");
    if (error.kind === "invalid_params") {
      return new FilesServiceError("not_file", "Path is not a regular file.");
    }
    if (error.kind === "io") {
      return new FilesServiceError("unavailable", "Could not read remote file.");
    }
  }
  return new FilesServiceError("unavailable", "Could not read remote file.");
}

import type { CoreFileReadResult, CoreMachineTarget } from "@sigo/environment/server";

import {
  FILES_DIFF_DEADLINE_MS,
  FILES_DIFF_MAX_BYTES,
  FILES_TEXT_MAX_LINES,
  validateRelativePath,
  type FilesDiffStatus,
} from "../contract.ts";
import { classifyFileBytes } from "./file-classification.ts";
import { parsePorcelainV2Status } from "./git-changes.ts";
import {
  buildFileDiffMeta,
  parseUnifiedDiff,
  runHardenedFileDiff,
  synthesizeUntrackedDiff,
} from "./git-diff.ts";
import { mapCoreReadFileError } from "./machine-core-errors.ts";
import {
  checkAborted,
  createMachineGitRunner,
  isMachineUnavailableError,
} from "./machine-git-exec.ts";
import { joinRemotePath, verifyPosixPathInsideRoot } from "./machine-remote-paths.ts";
import {
  FilesServiceError,
  type ResolvedWorktreeRoot,
  type WorktreeDiffOptions,
  type WorktreeDiffResult,
} from "./worktree-source.ts";

// Remote unified diff relative to HEAD via hardened git (ADR-0038, SIGO-427).

const SNIFF_BYTES = 8 * 1024;

export async function computeRemoteDiff(
  machine: CoreMachineTarget,
  root: ResolvedWorktreeRoot,
  relativePath: string,
  diffOptions: WorktreeDiffOptions,
  timeoutSeconds: number,
): Promise<WorktreeDiffResult> {
  const { rootHandle, revision, signal } = diffOptions;
  checkAborted(signal);
  if (root.kind !== "git") {
    throw new FilesServiceError("unavailable", "Diff is only available inside a Git repository.");
  }
  const checked = validateRelativePath(relativePath);
  if (!checked.ok || checked.path === "") {
    throw new FilesServiceError(
      checked.ok ? "not_file" : "invalid_path",
      checked.ok ? "Path is a directory." : checked.reason,
    );
  }

  const absPath = joinRemotePath(root.rootPath, checked.path);

  if (root.platform !== "windows") {
    await verifyPosixPathInsideRoot(machine, root.rootPath, absPath, timeoutSeconds, signal);
  }

  const git = createMachineGitRunner(machine, { timeoutSeconds });
  const statusResult = await git.run(
    [
      "--no-optional-locks",
      "status",
      "--porcelain=v2",
      "-z",
      "--untracked-files=all",
      "--no-renames",
      "--",
      checked.path,
    ],
    root.rootPath,
    { timeoutMs: FILES_DIFF_DEADLINE_MS, signal },
  );
  checkAborted(signal);
  if (!statusResult.ok) {
    if (statusResult.reason === "timeout") {
      throw new FilesServiceError("timeout", "Remote git status timed out.");
    }
    if (statusResult.reason === "aborted") {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    throw new FilesServiceError("unavailable", "Could not inspect remote Git status.");
  }

  const statusEntry = parsePorcelainV2Status(statusResult.stdout).find(
    (entry) => entry.path === checked.path,
  );

  // Untracked remote file: read via core `file.read` and synthesize all-added hunk on the server.
  if (statusEntry?.untracked) {
    if (!machine.readFile) {
      throw new FilesServiceError("unavailable", "Remote file reading is not available.");
    }
    let firstRead: CoreFileReadResult;
    try {
      firstRead = await machine.readFile(
        { path: absPath, offset: 1, limit: FILES_TEXT_MAX_LINES },
        signal,
      );
    } catch (error) {
      checkAborted(signal);
      const mapped = mapCoreReadFileError(error);
      if (mapped === "not_text") {
        return {
          meta: buildFileDiffMeta({
            root: rootHandle,
            path: checked.path,
            status: "untracked",
            added: 0,
            removed: 0,
            binary: true,
            oversized: false,
            untracked: true,
            revision,
          }),
          hunks: [],
        };
      }
      throw mapped;
    }

    let text = firstRead.text;
    let byteSize = Buffer.byteLength(text, "utf8");
    if (byteSize > FILES_DIFF_MAX_BYTES) {
      return {
        meta: buildFileDiffMeta({
          root: rootHandle,
          path: checked.path,
          status: "untracked",
          added: 0,
          removed: 0,
          binary: false,
          oversized: true,
          untracked: true,
          revision,
        }),
        hunks: [],
      };
    }
    if (firstRead.last < firstRead.lines) {
      try {
        const fullRead = await machine.readFile({ path: absPath }, signal);
        text = fullRead.text;
        byteSize = Buffer.byteLength(text, "utf8");
      } catch (error) {
        checkAborted(signal);
        if (isMachineUnavailableError(error)) {
          throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
        }
        byteSize = FILES_DIFF_MAX_BYTES + 1;
      }
      if (byteSize > FILES_DIFF_MAX_BYTES) {
        return {
          meta: buildFileDiffMeta({
            root: rootHandle,
            path: checked.path,
            status: "untracked",
            added: 0,
            removed: 0,
            binary: false,
            oversized: true,
            untracked: true,
            revision,
          }),
          hunks: [],
        };
      }
    }

    const rawBytes = Buffer.from(text, "utf8");
    const sniff = rawBytes.subarray(0, Math.min(rawBytes.byteLength, SNIFF_BYTES));
    const classified = await classifyFileBytes(sniff, rawBytes.byteLength);
    if (classified.kind !== "text") {
      return {
        meta: buildFileDiffMeta({
          root: rootHandle,
          path: checked.path,
          status: "untracked",
          added: 0,
          removed: 0,
          binary: true,
          oversized: false,
          untracked: true,
          revision,
        }),
        hunks: [],
      };
    }

    const synthesized = synthesizeUntrackedDiff(text);
    return {
      meta: buildFileDiffMeta({
        root: rootHandle,
        path: checked.path,
        status: "untracked",
        added: synthesized.added,
        removed: synthesized.removed,
        binary: false,
        oversized: false,
        untracked: true,
        revision,
      }),
      hunks: synthesized.hunks,
    };
  }

  const fallbackStatus: FilesDiffStatus = statusEntry ? statusEntry.status : "unchanged";

  // Best-effort POSIX size pre-check so >512 KiB modified files skip `git diff` cleanly.
  if (root.platform !== "windows" && fallbackStatus !== "deleted") {
    try {
      const wc = await machine.exec(
        { argv: ["wc", "-c", absPath], cwd: root.rootPath, timeoutSeconds },
        signal,
      );
      checkAborted(signal);
      if (wc.code === 0 && !wc.timedOut && !wc.truncated) {
        const firstToken = wc.stdout.toString("utf8").trim().split(/\s+/)[0];
        const remoteSize = firstToken ? Number.parseInt(firstToken, 10) : Number.NaN;
        if (Number.isFinite(remoteSize) && remoteSize > FILES_DIFF_MAX_BYTES) {
          let isBinary = false;
          if (machine.readFile) {
            try {
              await machine.readFile({ path: absPath, offset: 1, limit: 1 }, signal);
            } catch (error) {
              checkAborted(signal);
              if (mapCoreReadFileError(error) === "not_text") {
                isBinary = true;
              }
            }
          }
          return {
            meta: buildFileDiffMeta({
              root: rootHandle,
              path: checked.path,
              status: fallbackStatus,
              added: 0,
              removed: 0,
              binary: isBinary,
              oversized: !isBinary,
              untracked: false,
              revision,
            }),
            hunks: [],
          };
        }
      }
    } catch (error) {
      checkAborted(signal);
      if (isMachineUnavailableError(error)) {
        throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
      }
      // Ignore missing `wc` utility and proceed to hardened `git diff`.
    }
  }

  const diffRaw = await runHardenedFileDiff(git, root.rootPath, checked.path, signal);
  if (diffRaw.oversized) {
    return {
      meta: buildFileDiffMeta({
        root: rootHandle,
        path: checked.path,
        status: fallbackStatus === "unchanged" ? "modified" : fallbackStatus,
        added: 0,
        removed: 0,
        binary: false,
        oversized: true,
        untracked: false,
        revision,
      }),
      hunks: [],
    };
  }

  const parsed = parseUnifiedDiff(diffRaw.stdout);
  const resolvedStatus: FilesDiffStatus =
    statusEntry?.status ??
    parsed.detectedStatus ??
    (parsed.hunks.length > 0 || parsed.binary ? "modified" : "unchanged");

  if (parsed.binary) {
    return {
      meta: buildFileDiffMeta({
        root: rootHandle,
        path: checked.path,
        status: resolvedStatus,
        added: 0,
        removed: 0,
        binary: true,
        oversized: false,
        untracked: false,
        revision,
      }),
      hunks: [],
    };
  }

  return {
    meta: buildFileDiffMeta({
      root: rootHandle,
      path: checked.path,
      status: resolvedStatus,
      added: parsed.added,
      removed: parsed.removed,
      binary: false,
      oversized: false,
      untracked: false,
      revision,
    }),
    hunks: parsed.hunks,
  };
}

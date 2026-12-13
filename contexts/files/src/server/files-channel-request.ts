import { FILES_CHUNK_BYTES, type FilesRequestHeader } from "../contract.ts";
import type { FilesChannelState } from "./files-channel-session-types.ts";
import { FilesServiceError } from "./worktree-source.ts";

// Files channel request execution for one-shot and streaming operations (ADR-0038, SIGO-420).

const HIGH_WATER_BYTES = 256 * 1024;

export async function executeRequest(
  state: FilesChannelState,
  request: Exclude<
    FilesRequestHeader,
    { op: "cancel" | "watch" | "changes.watch" | "visibility" | "open_files" }
  >,
  controller: AbortController,
): Promise<void> {
  try {
    if (request.op === "root.open") {
      const root = await state.options.reader.openRoot(request.reference, controller.signal);
      if (!state.isEnded() && !controller.signal.aborted) {
        state.sendFrame({ id: request.id, op: "root.open.ok", root });
      }
      return;
    }
    if (request.op === "root.open_file") {
      if (!state.options.reader.openRootForFile) {
        state.sendFrame({
          id: request.id,
          op: "error",
          code: "unavailable",
          message: "Opening Files root by path is not available.",
        });
        return;
      }
      const opened = await state.options.reader.openRootForFile(
        {
          environmentId: request.environmentId,
          coreId: request.coreId,
          path: request.path,
        },
        controller.signal,
      );
      if (!state.isEnded() && !controller.signal.aborted) {
        state.sendFrame({
          id: request.id,
          op: "root.open.ok",
          root: opened.root,
          relativePath: opened.relativePath,
        });
      }
      return;
    }
    if (request.op === "root.open_space") {
      if (!state.options.reader.openRootForSpace) {
        state.sendFrame({
          id: request.id,
          op: "error",
          code: "unavailable",
          message: "Opening Files root by Space is not available.",
        });
        return;
      }
      const root = await state.options.reader.openRootForSpace(
        {
          environmentId: request.environmentId,
          coreId: request.coreId,
          spaceId: request.spaceId,
        },
        controller.signal,
      );
      if (!state.isEnded() && !controller.signal.aborted) {
        state.sendFrame({ id: request.id, op: "root.open.ok", root });
      }
      return;
    }
    if (request.op === "terminal.resolve") {
      if (!state.options.reader.resolveTerminalPath) {
        state.sendFrame({
          id: request.id,
          op: "error",
          code: "unavailable",
          message: "Resolving terminal paths is not available.",
        });
        return;
      }
      const resolved = await state.options.reader.resolveTerminalPath(
        request.reference,
        request.target,
        request.mode ?? "open",
        controller.signal,
      );
      if (!state.isEnded() && !controller.signal.aborted) {
        if (!resolved.found) {
          state.sendFrame({ id: request.id, op: "terminal.resolve.ok", found: false });
        } else {
          state.sendFrame({
            id: request.id,
            op: "terminal.resolve.ok",
            found: true,
            ...(resolved.root !== undefined ? { root: resolved.root } : {}),
            ...(resolved.relativePath !== undefined ? { relativePath: resolved.relativePath } : {}),
            ...(resolved.matchedLiteral ? { matchedLiteral: true } : {}),
          });
        }
      }
      return;
    }
    if (request.op === "file.read") {
      const result = await state.options.reader.readFile(
        request.root,
        request.path,
        { maxBytes: request.maxBytes, purpose: request.purpose },
        controller.signal,
      );
      if (state.isEnded() || controller.signal.aborted) return;

      const hasBody = result.meta.kind !== "binary" && result.meta.size > 0;
      if (!hasBody) {
        // Consume empty iterator so any deadline timer cleans up deterministically.
        for await (const _chunk of result.chunks) {
          break;
        }
        if (!state.isEnded() && !controller.signal.aborted) {
          state.sendFrame({
            id: request.id,
            op: "file.read.meta",
            meta: result.meta,
            done: true,
            partial: result.partial,
          });
        }
        return;
      }

      // Send metadata frame first so Peek can render its header/status shell immediately.
      let pendingBytes = state.sendFrame({
        id: request.id,
        op: "file.read.meta",
        meta: result.meta,
        done: false,
        partial: result.partial,
      });

      const iterator = result.chunks[Symbol.asyncIterator]();
      let seq = 0;
      let current = await iterator.next();
      if (current.done) {
        if (!state.isEnded() && !controller.signal.aborted) {
          state.sendFrame({ id: request.id, op: "file.read.chunk", seq: 0, done: true });
        }
        return;
      }

      while (!current.done) {
        if (state.isEnded() || controller.signal.aborted) {
          await iterator.return?.().catch(() => undefined);
          return;
        }
        const next = await iterator.next();
        if (state.isEnded() || controller.signal.aborted) {
          await iterator.return?.().catch(() => undefined);
          return;
        }
        if (pendingBytes > HIGH_WATER_BYTES) {
          await state.options.transport.drained();
          if (state.isEnded() || controller.signal.aborted) {
            await iterator.return?.().catch(() => undefined);
            return;
          }
        }
        pendingBytes = state.sendFrame(
          { id: request.id, op: "file.read.chunk", seq, done: Boolean(next.done) },
          current.value,
        );
        seq += 1;
        current = next;
      }
      return;
    }
    if (request.op === "file.diff") {
      const result = await state.options.reader.readDiff(
        request.root,
        request.path,
        controller.signal,
      );
      if (state.isEnded() || controller.signal.aborted) return;

      if (result.hunks.length === 0) {
        state.sendFrame({
          id: request.id,
          op: "file.diff.meta",
          meta: result.meta,
          done: true,
        });
        return;
      }

      let pendingBytes = state.sendFrame({
        id: request.id,
        op: "file.diff.meta",
        meta: result.meta,
        done: false,
      });

      const payloadBytes = new TextEncoder().encode(JSON.stringify(result.hunks));
      let seq = 0;
      for (let offset = 0; offset < payloadBytes.byteLength; offset += FILES_CHUNK_BYTES) {
        if (state.isEnded() || controller.signal.aborted) return;
        if (pendingBytes > HIGH_WATER_BYTES) {
          await state.options.transport.drained();
          if (state.isEnded() || controller.signal.aborted) return;
        }
        const end = Math.min(offset + FILES_CHUNK_BYTES, payloadBytes.byteLength);
        const done = end >= payloadBytes.byteLength;
        pendingBytes = state.sendFrame(
          { id: request.id, op: "file.diff.chunk", seq, done },
          payloadBytes.subarray(offset, end),
        );
        seq += 1;
      }
      return;
    }
    if (request.op === "search") {
      if (!state.options.pathIndex) {
        state.sendFrame({
          id: request.id,
          op: "error",
          code: "unavailable",
          message: "File search is not available.",
        });
        return;
      }
      const managed = state.options.reader.getRoot(request.root);
      if (!managed) {
        state.sendFrame({
          id: request.id,
          op: "error",
          code: "root_not_found",
          message: "Unknown Files root handle.",
        });
        return;
      }
      if (managed.scopedFilePath !== undefined) {
        state.sendFrame({
          id: request.id,
          op: "error",
          code: "outside_root",
          message: "Search is not allowed for a single-file root.",
        });
        return;
      }
      let pendingBytes = 0;
      for await (const chunk of state.options.pathIndex.search(
        managed,
        request.query,
        { limit: request.limit },
        controller.signal,
      )) {
        if (state.isEnded() || controller.signal.aborted) return;
        if (pendingBytes > HIGH_WATER_BYTES) {
          await state.options.transport.drained();
          if (state.isEnded() || controller.signal.aborted) return;
        }
        pendingBytes = state.sendFrame({
          id: request.id,
          op: "search.chunk",
          root: chunk.root,
          seq: chunk.seq,
          entries: chunk.entries,
          ancestors: chunk.ancestors,
          done: chunk.done,
          totalMatches: chunk.totalMatches,
          truncated: chunk.truncated,
          ...(chunk.indexTruncated ? { indexTruncated: true } : {}),
        });
      }
      return;
    }
    const listed = await state.options.reader.listDir(
      request.root,
      request.path,
      controller.signal,
    );
    if (!state.isEnded() && !controller.signal.aborted) {
      state.sendFrame({
        id: request.id,
        op: "dir.list.ok",
        root: listed.root,
        path: listed.path,
        entries: listed.entries,
        truncated: listed.truncated,
      });
    }
  } catch (error) {
    if (state.isEnded()) return;
    if (error instanceof FilesServiceError) {
      state.sendFrame({ id: request.id, op: "error", code: error.code, message: error.message });
    } else {
      state.sendFrame({
        id: request.id,
        op: "error",
        code: "internal_error",
        message: "Internal error.",
      });
    }
  } finally {
    state.activeOps.delete(request.id);
  }
}

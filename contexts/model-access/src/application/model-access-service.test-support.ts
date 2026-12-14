import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";

import { BOTS_TABLE_STUB } from "../infrastructure/bots-table-stub.test-support.ts";
import { MODEL_ACCESS_MIGRATIONS } from "../infrastructure/migrations.ts";
import { createModelAccessService, type ModelAccessService } from "./model-access-service.ts";

export interface ConnectFixture {
  readonly service: ModelAccessService;
  close(): void;
}

export function createConnectFixture(
  dirs: string[],
  fetchFn: typeof globalThis.fetch,
  options?: { readonly now?: () => number },
): ConnectFixture {
  const dir = mkdtempSync(join(tmpdir(), "sigo-model-connect-"));
  dirs.push(dir);
  const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
  runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);
  const service = createModelAccessService({
    sqlite,
    environmentId: "env-connect",
    stateDirectory: dir,
    loginShell: { run: async () => undefined },
    fetchFn,
    ...(options?.now !== undefined && { now: options.now }),
  });
  return {
    service,
    close() {
      service.close();
      sqlite.close();
    },
  };
}

export function anthropicToolOkResponse(): Response {
  return Response.json({
    id: "msg_probe_1",
    type: "message",
    role: "assistant",
    stop_reason: "tool_use",
    content: [
      {
        type: "tool_use",
        id: "toolu_probe_1",
        name: "sigo_probe_echo",
        input: { ok: true },
      },
    ],
  });
}

export function openAiToolOkResponse(): Response {
  return Response.json({
    id: "chatcmpl_probe_1",
    choices: [
      {
        index: 0,
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          tool_calls: [
            {
              id: "call_probe_1",
              type: "function",
              function: { name: "sigo_probe_echo", arguments: '{"ok":true}' },
            },
          ],
        },
      },
    ],
  });
}

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  cachedName,
  maxCachedNames,
  readCliCache,
  removeCliCache,
  writeCliCache,
} from "@sigo/host-daemon/cli-cache";
import { z } from "zod";

const scopeSchema = z.strictObject({
  accountId: z.string().min(1).max(256),
  receiptId: z.union([z.uuid(), z.literal("legacy")]),
});
export type CompletionScope = z.infer<typeof scopeSchema> & {
  service: string;
  localLinkAt?: number;
};

const computersSchema = z.strictObject({
  observedAt: z.number().int().nonnegative(),
  computers: z
    .array(
      z.strictObject({
        id: cachedName,
        name: cachedName,
        generation: cachedName.optional(),
        local: z.boolean(),
      }),
    )
    .max(maxCachedNames),
});
export type CachedComputer = z.infer<typeof computersSchema>["computers"][number];

const remoteAgentsSchema = z.strictObject({
  observedAt: z.number().int().nonnegative(),
  agents: z
    .array(z.strictObject({ name: cachedName, selector: z.string().min(1).max(2_048) }))
    .max(maxCachedNames),
});
export type CachedRemoteAgent = z.infer<typeof remoteAgentsSchema>["agents"][number];

function file(prefix: string, ...key: readonly string[]) {
  return prefix + "-" + createHash("sha256").update(JSON.stringify(key)).digest("hex") + ".json";
}

function scopeFile(service: string) {
  return file("scope", service);
}

export function publishCompletionScope(state: string, scope: CompletionScope) {
  const { service, accountId, receiptId } = scope;
  writeCliCache(state, scopeFile(service), scopeSchema.parse({ accountId, receiptId }));
}

export function clearCompletionScope(state: string, service: string) {
  const name = scopeFile(service);
  const scope = readCliCache(state, name, scopeSchema);
  removeCliCache(state, name);
  if (scope) removeCliCache(state, computerFile({ ...scope, service }));
}

export function readCompletionScope(state: string, service: string): CompletionScope | undefined {
  if (process.env.SIGO_TOKEN !== undefined) return;
  const saved = readCliCache(state, scopeFile(service), scopeSchema);
  return saved && { ...saved, service };
}

export function sameCompletionScope(state: string, scope: CompletionScope): boolean {
  const current = readCompletionScope(state, scope.service);
  return current?.accountId === scope.accountId && current.receiptId === scope.receiptId;
}

export async function activeCompletionScope(state: string): Promise<CompletionScope | undefined> {
  let service: string;
  try {
    const url = new URL(process.env.SIGO_SERVICE_ORIGIN ?? "https://api.sigo.sh");
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return;
    service = url.origin;
  } catch {
    return;
  }
  const scope = readCompletionScope(state, service);
  if (!scope) return;
  if (!existsSync(join(state, "environment.sqlite"))) return scope;
  try {
    const { readAccountLinkSnapshot } = await import("@sigo/environment/account-link-snapshot");
    const link = readAccountLinkSnapshot(state)?.link;
    if (!link || link.unlinkedAt) return scope;
    if (link.service === service && link.accountId === scope.accountId)
      return { ...scope, localLinkAt: link.linkedAt.getTime() };
  } catch {
    // An unreadable local link cannot establish account scope.
  }
}

function computerFile(scope: CompletionScope) {
  return file("computers", scope.service, scope.accountId, scope.receiptId);
}

export function saveCompletionComputers(
  state: string,
  scope: CompletionScope,
  computers: CachedComputer[],
) {
  if (!sameCompletionScope(state, scope)) return;
  writeCliCache(state, computerFile(scope), {
    observedAt: Date.now(),
    computers: computers.slice(0, maxCachedNames),
  });
}

export function readCompletionComputers(state: string, scope: CompletionScope) {
  return readCliCache(state, computerFile(scope), computersSchema)?.computers ?? [];
}

function remoteAgentFile(scope: CompletionScope, id: string, generation: string) {
  return file(
    "remote-agents",
    scope.service,
    scope.accountId,
    scope.receiptId,
    String(scope.localLinkAt),
    id,
    generation,
  );
}

export function saveRemoteAgentNames(
  state: string,
  scope: CompletionScope,
  id: string,
  generation: string,
  agents: CachedRemoteAgent[],
) {
  if (scope.localLinkAt === undefined || !sameCompletionScope(state, scope)) return;
  writeCliCache(state, remoteAgentFile(scope, id, generation), {
    observedAt: Date.now(),
    agents: agents.slice(0, maxCachedNames),
  });
}

export function removeRemoteAgentNames(
  state: string,
  scope: CompletionScope,
  id: string,
  generation: string,
): void {
  removeCliCache(state, remoteAgentFile(scope, id, generation));
}

export function readRemoteAgentNames(
  state: string,
  scope: CompletionScope,
  computer: CachedComputer,
) {
  if (scope.localLinkAt === undefined || !computer.generation || computer.local) return [];
  return (
    readCliCache(
      state,
      remoteAgentFile(scope, computer.id, computer.generation),
      remoteAgentsSchema,
    )?.agents ?? []
  );
}

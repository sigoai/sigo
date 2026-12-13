import { AccountSessionExpired } from "@sigo/accounts/client";
import { loadEnvironmentId } from "@sigo/environment/server";

import { checkLocalAccount, resolveAccount } from "./account-session.ts";
import { saveCompletionComputers, type CompletionScope } from "./completion-cache.ts";
import type { CliContext } from "./context.ts";
import { credentialReceipt } from "./credential-store.ts";
import { CliFailure } from "./output.ts";
import { requireReference } from "./reference-command.ts";
import { referenceControlCharacters, referencePart } from "./reference-grammar.ts";

export function accountFailure(error: unknown): never {
  if (error instanceof AccountSessionExpired)
    throw new CliFailure("sign_in_required", "Sign in to your Sigo account.", "sigo login");
  throw new CliFailure(
    "failed",
    "The Service could not complete the Computer request.",
    "sigo computer list",
  );
}

export async function computerCatalog(context: CliContext): Promise<ComputerCatalog> {
  const { api, service, account, credential, source } = await resolveAccount(context);
  const link = checkLocalAccount(context, service, account.id);
  const localId = link ? loadEnvironmentId(context.stateDirectory) : undefined;
  const { quota, environments } = await api.readEnvironments().catch(accountFailure);
  const completionScope =
    source === "stored" && "accountId" in credential
      ? {
          service: service.origin,
          accountId: account.id,
          receiptId: credentialReceipt(credential),
          ...(link && { localLinkAt: link.linkedAt.getTime() }),
        }
      : undefined;
  if (completionScope) {
    try {
      saveCompletionComputers(
        context.stateDirectory,
        completionScope,
        environments.map(({ id, name, generation }) => ({
          id,
          name,
          generation,
          local: id === localId,
        })),
      );
    } catch {
      // The live catalog still works if its private offline snapshot cannot be written.
    }
  }
  return {
    api,
    service,
    credential,
    completionScope,
    link,
    quota,
    entries: environments.map(
      ({ id, name, online, latencyMs, linkedAt, lastSeenAt, generation }) => ({
        generation,
        computer: {
          id,
          name,
          local: id === localId,
          online,
          latencyMs,
          linkedAt: linkedAt.toISOString(),
          lastSeenAt: lastSeenAt?.toISOString() ?? null,
        },
      }),
    ),
  };
}

export interface ComputerCatalog {
  api: Awaited<ReturnType<typeof resolveAccount>>["api"];
  service: URL;
  credential: Awaited<ReturnType<typeof resolveAccount>>["credential"];
  completionScope: CompletionScope | undefined;
  link: ReturnType<typeof checkLocalAccount>;
  quota: number;
  entries: {
    generation: string | undefined;
    computer: {
      id: string;
      name: string;
      local: boolean;
      online: boolean;
      latencyMs: number | null;
      linkedAt: string;
      lastSeenAt: string | null;
    };
  }[];
}
export type Computer = ComputerCatalog["entries"][number]["computer"];

export async function selectComputer(
  { entries }: ComputerCatalog,
  ref: string | undefined,
  command: string,
): Promise<ComputerCatalog["entries"][number]> {
  const local = entries.find(({ computer }) => computer.local);
  const selector = ref ?? (local && referencePart(local.computer.id, /[%:/]/gu));
  const { computerId } = await requireReference({
    kind: "computer",
    catalog: entries.map(({ computer: { id, name } }) => ({ id, name, targets: [] })),
    ...(selector !== undefined && { selector }),
    command,
  });
  const selected = entries.find(({ computer }) => computer.id === computerId);
  if (!selected) throw new CliFailure("failed", "Computer link unavailable.", "sigo computer list");
  return selected;
}

export function computerName(computer: Computer): string {
  return computer.name.replaceAll(referenceControlCharacters, " ");
}

export function connection(computer: Computer): string {
  if (computer.online)
    return computer.latencyMs === null ? "Online" : `Online (${computer.latencyMs} ms)`;
  return computer.lastSeenAt ? `Offline (last online ${computer.lastSeenAt})` : "Offline";
}

export function requireComputerWrite(computer: Computer): void {
  if (!computer.local && process.env.SIGO_ALLOW_REMOTE_WRITES !== "1")
    throw new CliFailure(
      "remote_write_disabled",
      "Cross-Computer writes are disabled.",
      "Run the command on the selected Computer.",
    );
}

export function requireGeneration(generation: string | undefined): string {
  if (generation) return generation;
  throw new CliFailure(
    "failed",
    "This Service does not report Computer link generations.",
    "Update the Service and run sigo computer list.",
  );
}

export function linkChanged(): never {
  throw new CliFailure(
    "failed",
    "The Computer's account link changed before the operation completed.",
    "Run sigo computer list and confirm the current link.",
  );
}

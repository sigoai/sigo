import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { AccountApi, AccountSessionExpired, GrantRefused } from "@sigo/accounts/client";
import { loadAccountLink } from "@sigo/environment/server";
import { z } from "zod";

import {
  REMOTE_RUNTIME_UPDATE_FEATURE,
  type RemoteComputerCommand,
  type RemoteComputerResult,
} from "./remote-computer-contract.ts";
import {
  RemoteComputerFailure,
  RemoteComputerPeer,
  type ComputerIdentity,
  type ComputerSession,
} from "./remote-computer-peer.ts";

const sessionRow = z.object({
  session: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code: z.string().max(16).nullable(),
  expires_at: z.number().int().nullable(),
});

function sessionStore(stateDirectory: string) {
  const path = join(stateDirectory, "remote-computers.sqlite");
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  }
  const file = lstatSync(path);
  if (!file.isFile() || file.uid !== process.getuid?.() || (file.mode & 0o077) !== 0)
    throw new Error("The remote Computer session store must be private to this user.");
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS sessions (
        scope TEXT PRIMARY KEY,
        session TEXT NOT NULL,
        code TEXT,
        expires_at INTEGER
      );
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function readSession(db: DatabaseSync, scope: string): ComputerSession | undefined {
  const parsed = sessionRow.safeParse(
    db.prepare("SELECT session, code, expires_at FROM sessions WHERE scope = ?").get(scope),
  );
  if (!parsed.success) return;
  const { session, code, expires_at: expiresAt } = parsed.data;
  return code && expiresAt !== null ? { session, code, expiresAt } : { session };
}

function saveSession(db: DatabaseSync, scope: string, value: ComputerSession) {
  db.prepare("INSERT OR REPLACE INTO sessions VALUES (?, ?, ?, ?)").run(
    scope,
    value.session,
    "code" in value ? value.code : null,
    "expiresAt" in value ? value.expiresAt : null,
  );
}

interface RemoteComputersOptions {
  stateDirectory: string;
  environmentId: string;
  identity: ComputerIdentity;
  version: () => string;
  allowWrites: boolean;
  shutdown: AbortSignal;
}

export function createRemoteComputers(
  options: RemoteComputersOptions,
): (command: RemoteComputerCommand) => Promise<RemoteComputerResult> {
  const running = new Map<string, Promise<RemoteComputerResult>>();

  async function execute(command: RemoteComputerCommand): Promise<RemoteComputerResult> {
    const { stateDirectory, environmentId, identity } = options;
    const link = loadAccountLink(stateDirectory);
    if (
      !link ||
      link.unlinkedAt ||
      link.service !== command.service ||
      command.id === environmentId
    )
      return { kind: "error", code: "account_mismatch" };
    if (command.action === "update" && !options.allowWrites)
      return { kind: "error", code: "remote_write_disabled" };
    const signal = AbortSignal.any([options.shutdown, AbortSignal.timeout(14_000)]);
    const account = new AccountApi(new URL(link.service), {
      bearer: () => command.bearer,
      redirect: "error",
    });
    const accountSession = await account.readSession(signal);
    if (!accountSession) return { kind: "error", code: "sign_in_required" };
    if (accountSession.user.id !== link.accountId)
      return { kind: "error", code: "account_mismatch" };
    const [{ environments }, relay, credential] = await Promise.all([
      account.readEnvironments(signal),
      account.readRelay(signal),
      account.readAccountToken(signal),
    ]);
    const source = environments.find(({ id }) => id === environmentId);
    const target = environments.find(({ id }) => id === command.id);
    if (
      !source?.generation ||
      source.publicKey !== identity.publicKey ||
      target?.generation !== command.generation
    )
      return { kind: "error", code: "link_changed" };
    if (!target.online) return { kind: "error", code: "computer_offline" };

    const assertCurrent = () => {
      signal.throwIfAborted();
      const current = loadAccountLink(stateDirectory);
      if (
        !current ||
        current.unlinkedAt ||
        current.service !== link.service ||
        current.accountId !== link.accountId ||
        current.linkedAt.getTime() !== link.linkedAt.getTime()
      )
        throw new RemoteComputerFailure("link_changed");
    };
    const scope = createHash("sha256")
      .update(
        JSON.stringify([
          link.service,
          link.accountId,
          source.id,
          source.generation,
          source.publicKey,
          target.id,
          target.generation,
          target.publicKey,
        ]),
      )
      .digest("hex");
    const peer = new RemoteComputerPeer({
      target: { relay, credential, environmentId: target.id, pin: target.publicKey },
      identity,
      signal,
      assertCurrent,
    });
    using db = sessionStore(stateDirectory);
    let stored = readSession(db, scope);
    if (stored && "code" in stored) {
      const approval = await peer.approval(stored.session);
      if (approval.state === "pending")
        return { kind: "pending", code: stored.code, expiresAt: approval.expiresAt };
      if (approval.state === "denied") {
        db.prepare("DELETE FROM sessions WHERE scope = ?").run(scope);
        return { kind: "error", code: "device_revoked" };
      }
      if (approval.state === "approved") {
        stored = { session: stored.session };
        saveSession(db, scope, stored);
      } else stored = undefined;
    }

    let state = stored && (await peer.devices(stored.session));
    if (!state) {
      const name = source.name
        .replace(/[\p{Cc}\p{Cf}]/gu, " ")
        .trim()
        .slice(0, 64);
      stored = await peer.connect(account, name || "Computer");
      saveSession(db, scope, stored);
      if ("code" in stored)
        return { kind: "pending", code: stored.code, expiresAt: stored.expiresAt };
      state = await peer.devices(stored.session);
    }
    if (!stored || !state) return { kind: "error", code: "device_revoked" };
    const hello = await peer.hello(options.version(), stored.session);
    if (
      hello.result.kind === "incompatible" &&
      (command.action !== "update" || hello.result.action === "update_client")
    )
      return { kind: "error", code: hello.result.action };
    if (command.action === "devices") return { kind: "devices", state };
    if (command.action === "connect")
      return { kind: "connected", version: hello.daemon.appVersion };
    if (!hello.daemon.features.includes(REMOTE_RUNTIME_UPDATE_FEATURE))
      return { kind: "error", code: "update_unavailable" };
    await peer.update(stored.session, target.generation, {
      id: source.id,
      generation: source.generation,
    });
    return { kind: "update_started" };
  }

  return async (command) => {
    // A target can hold only one pending request for this Environment key. Serialize enrollment and writes.
    const key = JSON.stringify([command.service, command.id]);
    const previous = running.get(key);
    const next = (async (): Promise<RemoteComputerResult> => {
      await previous;
      try {
        return await execute(command);
      } catch (error: unknown) {
        if (error instanceof RemoteComputerFailure) return { kind: "error", code: error.code };
        if (error instanceof AccountSessionExpired)
          return { kind: "error", code: "sign_in_required" };
        if (error instanceof GrantRefused) return { kind: "error", code: "link_changed" };
        return { kind: "error", code: "failed" };
      }
    })();
    running.set(key, next);
    try {
      return await next;
    } finally {
      if (running.get(key) === next) running.delete(key);
    }
  };
}

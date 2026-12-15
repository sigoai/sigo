import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  type BotConversationItem,
  type BotPresenceSnapshotPlaintext,
  type BotReadArchivePagePlaintext,
  type BotReadArchivePageRef,
  type BotReadSnapshotPlaintext,
  type PublishBotSnapshotsResponse,
} from "@sigo/bots/contract";
import type { BotService } from "@sigo/bots/server";
import {
  botArchivePageAad,
  botMigrationSnapshotAad,
  botMigrationSnapshotPath,
  botPresenceSnapshotAad,
  botPresenceSnapshotPath,
  botReadArchivePagePath,
  botReadSnapshotAad,
  botReadSnapshotPath,
  encryptE2eJson,
  generateSnapshotKey,
  sha256Hex,
  snapshotKeyMaterialSchema,
  type SnapshotKeyMaterial,
} from "@sigo/cloud-environments/contract";
import type { ConnectorService } from "@sigo/connectors/server";
import { ENVIRONMENT_REQUEST_SCHEME, environmentRequestMessage } from "@sigo/relay/contract";
import type { RoutineService } from "@sigo/routines/server";
import type { SkillService } from "@sigo/skills/server";

import type { BotMigrationBundle } from "./bot-migration-api.ts";

const SNAPSHOT_KEY_FILE = "snapshot-key.json";
const DEFAULT_HOT_WINDOW_SIZE = 80;
const DEFAULT_ARCHIVE_PAGE_SIZE = 40;
const DEFAULT_PUBLISH_DEBOUNCE_MS = 250;

export interface BotSnapshotPublisherOptions {
  readonly stateDirectory: string;
  readonly environmentId: string;
  readonly environmentName: string;
  readonly bots: BotService;
  readonly skills?: SkillService | undefined;
  readonly routines?: RoutineService | undefined;
  readonly connectors?: ConnectorService | undefined;
  readonly serviceOrigin: () => URL | undefined;
  readonly signEnvironmentMessage: (message: string) => Promise<string>;
  readonly hotWindowSize?: number | undefined;
  readonly archivePageSize?: number | undefined;
  readonly debounceMs?: number | undefined;
  readonly fetchFn?: typeof globalThis.fetch | undefined;
  readonly now?: (() => number) | undefined;
}

export interface BotSnapshotPublisher {
  readonly key: SnapshotKeyMaterial;
  start(): () => void;
  schedulePublish(botId?: string): void;
  publishAllNow(): Promise<PublishBotSnapshotsResponse>;
  publishForBot(botId: string): Promise<boolean>;
}

/** Loads or atomically creates the environment's 256-bit AES-GCM snapshot key (`0600` in `$SIGO_STATE_DIR`). */
export function loadOrCreateSnapshotKey(stateDirectory: string): SnapshotKeyMaterial {
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  const filePath = join(stateDirectory, SNAPSHOT_KEY_FILE);
  if (existsSync(filePath)) {
    const raw = readFileSync(filePath, "utf8");
    return snapshotKeyMaterialSchema.parse(JSON.parse(raw));
  }
  const generated = generateSnapshotKey();
  const tempPath = `${filePath}.tmp.${process.pid}`;
  writeFileSync(tempPath, `${JSON.stringify(generated, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tempPath, 0o600);
  renameSync(tempPath, filePath);
  return generated;
}

interface ArchiveSplitResult {
  readonly hotItems: readonly BotConversationItem[];
  readonly archiveChunks: readonly {
    readonly pageId: string;
    readonly fromSeq: number;
    readonly toSeq: number;
    readonly items: readonly BotConversationItem[];
  }[];
}

/**
 * Splits a Bot's ordered conversation items into immutable generational cold-archive pages
 * plus a bounded hot window kept in the main `EncryptedBotReadSnapshot`.
 */
export function splitConversationArchivePages(
  items: readonly BotConversationItem[],
  hotWindowSize: number,
  archivePageSize: number,
): ArchiveSplitResult {
  if (items.length <= hotWindowSize) {
    return { hotItems: items, archiveChunks: [] };
  }
  const coldCount = items.length - hotWindowSize;
  const coldItems = items.slice(0, coldCount);
  const hotItems = items.slice(coldCount);

  const archiveChunks: Array<{
    readonly pageId: string;
    readonly fromSeq: number;
    readonly toSeq: number;
    readonly items: readonly BotConversationItem[];
  }> = [];

  for (let offset = 0; offset < coldItems.length; offset += archivePageSize) {
    const chunk = coldItems.slice(offset, offset + archivePageSize);
    const first = chunk[0];
    const last = chunk[chunk.length - 1];
    if (!first || !last) continue;
    archiveChunks.push({
      pageId: `v${BOT_CONVERSATION_PROTOCOL_VERSION}-page-${first.seq}-${last.seq}`,
      fromSeq: first.seq,
      toSeq: last.seq,
      items: chunk,
    });
  }

  return { hotItems, archiveChunks };
}

/**
 * Host daemon E2E-encrypted snapshot publisher (ADR-0030, SIGO-379):
 * Publishes `BotPresenceSnapshot` (sidebar metadata), `EncryptedBotReadSnapshot` (recent history,
 * tasks, decisions, proofs, documents), and generational R2 cold-archive pages to `apps/relay`
 * using AES-256-GCM so `apps/relay` never sees plaintext and trusted devices can browse offline,
 * hibernated, or 100% quota-exhausted Bots with zero container wakes.
 */
function parsePositiveIntEnv(name: string): number | undefined {
  const raw = process.env[name];
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export function createBotSnapshotPublisher(
  options: BotSnapshotPublisherOptions,
): BotSnapshotPublisher {
  const key = loadOrCreateSnapshotKey(options.stateDirectory);
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const clock = options.now ?? (() => Date.now());
  const hotWindowSize = Math.max(
    1,
    options.hotWindowSize ??
      parsePositiveIntEnv("SIGO_BOT_SNAPSHOT_HOT_WINDOW") ??
      DEFAULT_HOT_WINDOW_SIZE,
  );
  const archivePageSize = Math.max(
    1,
    options.archivePageSize ??
      parsePositiveIntEnv("SIGO_BOT_SNAPSHOT_ARCHIVE_PAGE_SIZE") ??
      DEFAULT_ARCHIVE_PAGE_SIZE,
  );
  const debounceMs = Math.max(
    10,
    options.debounceMs ??
      parsePositiveIntEnv("SIGO_BOT_SNAPSHOT_DEBOUNCE_MS") ??
      DEFAULT_PUBLISH_DEBOUNCE_MS,
  );

  let presenceSeq = 0;
  const readSeqByBot = new Map<string, number>();
  const uploadedArchiveHashes = new Map<string, string>();
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<PublishBotSnapshotsResponse> | undefined;
  let publishAgain = false;

  async function signedPut(path: string, body: string): Promise<boolean> {
    const origin = options.serviceOrigin();
    if (!origin) return false;
    const timestamp = clock();
    const bodyDigest = createHash("sha256").update(body).digest("base64url");
    const message = environmentRequestMessage({
      method: "PUT",
      path,
      timestamp,
      bodyDigest,
    });
    const signature = await options.signEnvironmentMessage(message);
    const response = await fetchFn(new URL(path, origin), {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `${ENVIRONMENT_REQUEST_SCHEME} ${timestamp}.${signature}`,
      },
      body,
      signal: AbortSignal.timeout(5_000),
    });
    return response.ok;
  }

  async function publishPresence(): Promise<number | null> {
    const origin = options.serviceOrigin();
    if (!origin) return null;
    const updatedAt = clock();
    presenceSeq = Math.max(presenceSeq + 1, updatedAt);
    const plaintext: BotPresenceSnapshotPlaintext = {
      version: 1,
      environmentId: options.environmentId,
      environmentName: options.environmentName,
      updatedAt,
      bots: options.bots.listBots(),
    };
    const ciphertext = await encryptE2eJson({
      keyBase64Url: key.keyBase64Url,
      aad: botPresenceSnapshotAad(options.environmentId, presenceSeq),
      payload: plaintext,
    });
    const ok = await signedPut(
      botPresenceSnapshotPath(options.environmentId),
      JSON.stringify({
        snapshotSeq: presenceSeq,
        keyId: key.keyId,
        ciphertext,
        updatedAt,
      }),
    );
    return ok ? presenceSeq : null;
  }

  async function publishReadSnapshotForBot(botId: string): Promise<boolean> {
    const origin = options.serviceOrigin();
    if (!origin) return false;
    const detail = options.bots.getBot(botId);
    if (!detail || detail.activeTurn) return false;

    const updatedAt = clock();
    const { hotItems, archiveChunks } = splitConversationArchivePages(
      detail.items,
      hotWindowSize,
      archivePageSize,
    );

    const archivePages: BotReadArchivePageRef[] = [];
    for (const chunk of archiveChunks) {
      const cacheKey = `${botId}:${chunk.pageId}`;
      const existingHash = uploadedArchiveHashes.get(cacheKey);
      if (existingHash) {
        archivePages.push({
          pageId: chunk.pageId,
          fromSeq: chunk.fromSeq,
          toSeq: chunk.toSeq,
          itemCount: chunk.items.length,
          contentHash: existingHash,
        });
        continue;
      }

      const archivePayload: BotReadArchivePagePlaintext = {
        version: BOT_CONVERSATION_PROTOCOL_VERSION,
        environmentId: options.environmentId,
        botId,
        pageId: chunk.pageId,
        fromSeq: chunk.fromSeq,
        toSeq: chunk.toSeq,
        items: chunk.items,
      };
      const pageCiphertext = await encryptE2eJson({
        keyBase64Url: key.keyBase64Url,
        aad: botArchivePageAad(options.environmentId, botId, chunk.pageId),
        payload: archivePayload,
      });
      const pageHash = await sha256Hex(pageCiphertext);
      const uploaded = await signedPut(
        botReadArchivePagePath(options.environmentId, botId, chunk.pageId),
        JSON.stringify({
          contentHash: pageHash,
          ciphertext: pageCiphertext,
          updatedAt,
        }),
      );
      if (uploaded) {
        uploadedArchiveHashes.set(cacheKey, pageHash);
        archivePages.push({
          pageId: chunk.pageId,
          fromSeq: chunk.fromSeq,
          toSeq: chunk.toSeq,
          itemCount: chunk.items.length,
          contentHash: pageHash,
        });
      }
    }

    const prevSeq = readSeqByBot.get(botId) ?? 0;
    const nextSeq = Math.max(prevSeq + 1, updatedAt);
    readSeqByBot.set(botId, nextSeq);

    const snapshotPayload: BotReadSnapshotPlaintext = {
      version: BOT_CONVERSATION_PROTOCOL_VERSION,
      environmentId: options.environmentId,
      environmentName: options.environmentName,
      updatedAt,
      bot: detail.bot,
      items: hotItems,
      archivePages,
      documents: detail.documents,
      tasks: detail.tasks,
      decisionCards: detail.decisionCards,
      delegatedAnswers: detail.delegatedAnswers,
      proofs: detail.proofs,
    };

    const ciphertext = await encryptE2eJson({
      keyBase64Url: key.keyBase64Url,
      aad: botReadSnapshotAad(options.environmentId, botId, nextSeq),
      payload: snapshotPayload,
    });
    const contentHash = await sha256Hex(ciphertext);
    const readOk = await signedPut(
      botReadSnapshotPath(options.environmentId, botId),
      JSON.stringify({
        snapshotSeq: nextSeq,
        contentHash,
        ciphertext,
        updatedAt,
      }),
    );

    // Also publish an E2E-encrypted Bot migration snapshot so offline, hibernated, or 100%
    // quota-exhausted Bots can still migrate cleanly to another environment with zero wake.
    if (options.skills && options.routines && options.connectors) {
      const core = options.bots.exportBotCoreData(botId);
      if (core) {
        const migrationBundle: BotMigrationBundle = {
          version: 1,
          sourceEnvironmentId: options.environmentId,
          sourceEnvironmentName: options.environmentName || "This computer",
          exportedAt: updatedAt,
          core,
          skills: options.skills.exportMigrationBundle(botId),
          routines: options.routines.exportBotRoutines(botId),
          connectorGrants: options.connectors.exportBotGrants(botId),
        };
        const migCiphertext = await encryptE2eJson({
          keyBase64Url: key.keyBase64Url,
          aad: botMigrationSnapshotAad(options.environmentId, botId, nextSeq),
          payload: migrationBundle,
        });
        const migHash = await sha256Hex(migCiphertext);
        await signedPut(
          botMigrationSnapshotPath(options.environmentId, botId),
          JSON.stringify({
            snapshotSeq: nextSeq,
            contentHash: migHash,
            ciphertext: migCiphertext,
            updatedAt,
          }),
        ).catch(() => false);
      }
    }

    return readOk;
  }

  async function publishAllNow(): Promise<PublishBotSnapshotsResponse> {
    if (inFlight) return inFlight;
    const run = (async (): Promise<PublishBotSnapshotsResponse> => {
      if (!options.serviceOrigin()) {
        return { published: false, presenceSeq: null, botsPublished: 0 };
      }
      const seq = await publishPresence().catch(() => null);
      const bots = options.bots.listBots();
      let botsPublished = 0;
      for (const bot of bots) {
        const ok = await publishReadSnapshotForBot(bot.id).catch(() => false);
        if (ok) botsPublished += 1;
      }
      return {
        published: seq !== null,
        presenceSeq: seq,
        botsPublished,
      };
    })();
    inFlight = run;
    try {
      return await run;
    } finally {
      inFlight = undefined;
      if (publishAgain) {
        publishAgain = false;
        schedulePublish();
      }
    }
  }

  function schedulePublish(): void {
    if (!options.serviceOrigin()) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      if (inFlight) publishAgain = true;
      else void publishAllNow();
    }, debounceMs);
    debounceTimer.unref();
  }

  function start(): () => void {
    const unsubscribe = options.bots.subscribe((event) => {
      if (
        event.kind === "turn_finished" ||
        event.kind === "bots_updated" ||
        event.kind === "task_updated" ||
        event.kind === "decision_card_updated" ||
        event.kind === "documents_updated" ||
        event.kind === "proof_updated" ||
        event.kind === "bot_deleted"
      ) {
        schedulePublish();
      }
    });
    return () => {
      unsubscribe();
      publishAgain = false;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
    };
  }

  return {
    key,
    start,
    schedulePublish,
    publishAllNow,
    publishForBot: publishReadSnapshotForBot,
  };
}

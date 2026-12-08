import {
  BOT_API_PATHS,
  answerDecisionCardResponseSchema,
  botInboxResponseSchema,
  botSnapshotKeyResponseSchema,
  botStreamEventSchema,
  correctDelegatedAnswerResponseSchema,
  createBotResponseSchema,
  createBotTaskResponseSchema,
  deleteBotResponseSchema,
  exportBotMigrationResponseSchema,
  getBotDocumentResponseSchema,
  getBotResponseSchema,
  getProofDiffResponseSchema,
  importBotMigrationResponseSchema,
  listBotTasksResponseSchema,
  listBotsResponseSchema,
  listDeliveryProofsResponseSchema,
  markBotReadResponseSchema,
  openLivePreviewResponseSchema,
  publishBotSnapshotsResponseSchema,
  replyDecisionCardResponseSchema,
  saveBotDocumentResponseSchema,
  sendBotMessageResponseSchema,
  submitDeliveryProofResponseSchema,
  updateBotPolicyResponseSchema,
  updateBotResponseSchema,
  updateBotTaskResponseSchema,
  type AnswerDecisionCardRequest,
  type AnswerDecisionCardResponse,
  type BotDocumentKind,
  type BotInboxResponse,
  type BotSnapshotKeyResponse,
  type BotStreamEvent,
  type CorrectDelegatedAnswerRequest,
  type CorrectDelegatedAnswerResponse,
  type CreateBotRequest,
  type CreateBotResponse,
  type CreateBotTaskRequest,
  type CreateBotTaskResponse,
  type DeleteBotResponse,
  type ExportBotMigrationRequest,
  type ExportBotMigrationResponse,
  type GetBotDocumentResponse,
  type GetBotResponse,
  type GetProofDiffRequest,
  type GetProofDiffResponse,
  type ImportBotMigrationRequest,
  type ImportBotMigrationResponse,
  type ListBotTasksResponse,
  type ListBotsResponse,
  type ListDeliveryProofsResponse,
  type MarkBotReadResponse,
  type OpenLivePreviewRequest,
  type OpenLivePreviewResponse,
  type PublishBotSnapshotsResponse,
  type ReplyDecisionCardRequest,
  type ReplyDecisionCardResponse,
  type SaveBotDocumentResponse,
  type SendBotMessageRequest,
  type SendBotMessageResponse,
  type SubmitDeliveryProofRequest,
  type SubmitDeliveryProofResponse,
  type UpdateBotPolicyRequest,
  type UpdateBotPolicyResponse,
  type UpdateBotRequest,
  type UpdateBotResponse,
  type UpdateBotTaskRequest,
  type UpdateBotTaskResponse,
} from "./contract.ts";

/** Maximum single NDJSON event line length accepted from `/api/bots/stream` (fail closed on overflow). */
export const MAX_BOT_STREAM_LINE_BYTES: number = 512 * 1024;

/** Minimal transport abstraction injected by Web, Desktop, or Mobile shells. */
export interface BotApiTransport {
  postJson(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  openStream(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Response>;
}

export async function listBots(
  transport: BotApiTransport,
  signal?: AbortSignal,
): Promise<ListBotsResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.list, {}, signal);
  return listBotsResponseSchema.parse(raw);
}

export async function createBot(
  transport: BotApiTransport,
  request: CreateBotRequest,
  signal?: AbortSignal,
): Promise<CreateBotResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.create,
    {
      name: request.name,
      preset: request.preset,
      avatar: request.avatar,
      ...(request.responsibility !== undefined && { responsibility: request.responsibility }),
      ...(request.runtime !== undefined && { runtime: request.runtime }),
      ...(request.agentDriver !== undefined && { agentDriver: request.agentDriver }),
      ...(request.imports !== undefined && { imports: request.imports }),
    },
    signal,
  );
  return createBotResponseSchema.parse(raw);
}

export async function getBot(
  transport: BotApiTransport,
  botId: string,
  signal?: AbortSignal,
): Promise<GetBotResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.get, { botId }, signal);
  return getBotResponseSchema.parse(raw);
}

export async function sendBotMessage(
  transport: BotApiTransport,
  request: SendBotMessageRequest,
  signal?: AbortSignal,
): Promise<SendBotMessageResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.message,
    {
      botId: request.botId,
      text: request.text,
      operationId: request.operationId,
      ...(request.untrustedSource !== undefined && { untrustedSource: request.untrustedSource }),
    },
    signal,
  );
  return sendBotMessageResponseSchema.parse(raw);
}

export async function markBotRead(
  transport: BotApiTransport,
  botId: string,
  readSeq: number,
  signal?: AbortSignal,
): Promise<MarkBotReadResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.markRead, { botId, readSeq }, signal);
  return markBotReadResponseSchema.parse(raw);
}

export async function updateBot(
  transport: BotApiTransport,
  request: UpdateBotRequest,
  signal?: AbortSignal,
): Promise<UpdateBotResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.update,
    {
      botId: request.botId,
      action: request.action,
      ...(request.name !== undefined && { name: request.name }),
    },
    signal,
  );
  return updateBotResponseSchema.parse(raw);
}

export async function getBotDocument(
  transport: BotApiTransport,
  botId: string,
  kind: BotDocumentKind,
  signal?: AbortSignal,
): Promise<GetBotDocumentResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.getDocument, { botId, kind }, signal);
  return getBotDocumentResponseSchema.parse(raw);
}

export async function saveBotDocument(
  transport: BotApiTransport,
  botId: string,
  kind: BotDocumentKind,
  content: string,
  signal?: AbortSignal,
): Promise<SaveBotDocumentResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.saveDocument,
    { botId, kind, content },
    signal,
  );
  return saveBotDocumentResponseSchema.parse(raw);
}

export async function deleteBot(
  transport: BotApiTransport,
  botId: string,
  signal?: AbortSignal,
): Promise<DeleteBotResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.delete, { botId }, signal);
  return deleteBotResponseSchema.parse(raw);
}

export async function listBotTasks(
  transport: BotApiTransport,
  botId: string,
  signal?: AbortSignal,
): Promise<ListBotTasksResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.listTasks, { botId }, signal);
  return listBotTasksResponseSchema.parse(raw);
}

export async function createBotTask(
  transport: BotApiTransport,
  request: CreateBotTaskRequest,
  signal?: AbortSignal,
): Promise<CreateBotTaskResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.createTask,
    {
      botId: request.botId,
      title: request.title,
      ...(request.source !== undefined && { source: request.source }),
      ...(request.acceptanceCriteria !== undefined && {
        acceptanceCriteria: request.acceptanceCriteria,
      }),
      ...(request.startSession !== undefined && { startSession: request.startSession }),
      ...(request.command !== undefined && { command: request.command }),
      ...(request.cwd !== undefined && { cwd: request.cwd }),
    },
    signal,
  );
  return createBotTaskResponseSchema.parse(raw);
}

export async function updateBotTask(
  transport: BotApiTransport,
  request: UpdateBotTaskRequest,
  signal?: AbortSignal,
): Promise<UpdateBotTaskResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.updateTask,
    {
      botId: request.botId,
      taskId: request.taskId,
      action: request.action,
      ...(request.status !== undefined && { status: request.status }),
      ...(request.criteria !== undefined && { criteria: request.criteria }),
    },
    signal,
  );
  return updateBotTaskResponseSchema.parse(raw);
}

export async function answerDecisionCard(
  transport: BotApiTransport,
  request: AnswerDecisionCardRequest,
  signal?: AbortSignal,
): Promise<AnswerDecisionCardResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.answerDecision,
    {
      botId: request.botId,
      cardId: request.cardId,
      expectedVersion: request.expectedVersion,
      answer: request.answer,
      ...(request.deviceLabel !== undefined && { deviceLabel: request.deviceLabel }),
    },
    signal,
  );
  return answerDecisionCardResponseSchema.parse(raw);
}

export async function replyDecisionCard(
  transport: BotApiTransport,
  request: ReplyDecisionCardRequest,
  signal?: AbortSignal,
): Promise<ReplyDecisionCardResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.replyDecision,
    {
      botId: request.botId,
      cardId: request.cardId,
      text: request.text,
      operationId: request.operationId,
    },
    signal,
  );
  return replyDecisionCardResponseSchema.parse(raw);
}

export async function correctDelegatedAnswer(
  transport: BotApiTransport,
  request: CorrectDelegatedAnswerRequest,
  signal?: AbortSignal,
): Promise<CorrectDelegatedAnswerResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.correctDelegated,
    {
      botId: request.botId,
      delegatedAnswerId: request.delegatedAnswerId,
      correction: request.correction,
    },
    signal,
  );
  return correctDelegatedAnswerResponseSchema.parse(raw);
}

export async function updateBotPolicy(
  transport: BotApiTransport,
  request: UpdateBotPolicyRequest,
  signal?: AbortSignal,
): Promise<UpdateBotPolicyResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.updatePolicy,
    {
      botId: request.botId,
      ...(request.autonomyLevel !== undefined && { autonomyLevel: request.autonomyLevel }),
      ...(request.guardrails !== undefined && { guardrails: request.guardrails }),
    },
    signal,
  );
  return updateBotPolicyResponseSchema.parse(raw);
}

export async function listBotInbox(
  transport: BotApiTransport,
  signal?: AbortSignal,
): Promise<BotInboxResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.inbox, {}, signal);
  return botInboxResponseSchema.parse(raw);
}

export async function submitDeliveryProof(
  transport: BotApiTransport,
  request: SubmitDeliveryProofRequest,
  signal?: AbortSignal,
): Promise<SubmitDeliveryProofResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.submitDelivery,
    {
      botId: request.botId,
      taskId: request.taskId,
      summary: request.summary,
      ...(request.runId !== undefined && { runId: request.runId }),
      ...(request.title !== undefined && { title: request.title }),
      ...(request.elapsedMs !== undefined && { elapsedMs: request.elapsedMs }),
      ...(request.criteria !== undefined && { criteria: request.criteria }),
      ...(request.checks !== undefined && { checks: request.checks }),
      ...(request.media !== undefined && { media: request.media }),
      ...(request.preview !== undefined && { preview: request.preview }),
      ...(request.files !== undefined && { files: request.files }),
      ...(request.additions !== undefined && { additions: request.additions }),
      ...(request.deletions !== undefined && { deletions: request.deletions }),
      ...(request.totalFiles !== undefined && { totalFiles: request.totalFiles }),
      ...(request.prUrl !== undefined && { prUrl: request.prUrl }),
      ...(request.prLabel !== undefined && { prLabel: request.prLabel }),
      ...(request.terminalRef !== undefined && { terminalRef: request.terminalRef }),
    },
    signal,
  );
  return submitDeliveryProofResponseSchema.parse(raw);
}

export async function listDeliveryProofs(
  transport: BotApiTransport,
  botId: string,
  taskId?: string,
  signal?: AbortSignal,
): Promise<ListDeliveryProofsResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.listProofs,
    {
      botId,
      ...(taskId !== undefined && { taskId }),
    },
    signal,
  );
  return listDeliveryProofsResponseSchema.parse(raw);
}

export async function getProofDiff(
  transport: BotApiTransport,
  request: GetProofDiffRequest,
  signal?: AbortSignal,
): Promise<GetProofDiffResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.getProofDiff,
    {
      botId: request.botId,
      proofId: request.proofId,
      ...(request.filePath !== undefined && { filePath: request.filePath }),
    },
    signal,
  );
  return getProofDiffResponseSchema.parse(raw);
}

export async function openLivePreview(
  transport: BotApiTransport,
  request: OpenLivePreviewRequest,
  signal?: AbortSignal,
): Promise<OpenLivePreviewResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.openPreview,
    {
      botId: request.botId,
      proofId: request.proofId,
      ...(request.wake !== undefined && { wake: request.wake }),
    },
    signal,
  );
  return openLivePreviewResponseSchema.parse(raw);
}

export async function wakeLivePreview(
  transport: BotApiTransport,
  botId: string,
  proofId: string,
  signal?: AbortSignal,
): Promise<OpenLivePreviewResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.wakePreview, { botId, proofId }, signal);
  return openLivePreviewResponseSchema.parse(raw);
}

/** Fetches the environment's E2E snapshot decryption key over the authenticated Companion channel. */
export async function getBotSnapshotKey(
  transport: BotApiTransport,
  signal?: AbortSignal,
): Promise<BotSnapshotKeyResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.snapshotKey, {}, signal);
  return botSnapshotKeyResponseSchema.parse(raw);
}

/** Triggers an immediate encrypted snapshot flush (used before hibernation or in tests). */
export async function publishBotSnapshots(
  transport: BotApiTransport,
  signal?: AbortSignal,
): Promise<PublishBotSnapshotsResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.publishSnapshots, {}, signal);
  return publishBotSnapshotsResponseSchema.parse(raw);
}

/** Exports a Bot into an E2E-encrypted migration bundle (checking/handling active tasks per policy). */
export async function exportBotMigration(
  transport: BotApiTransport,
  request: ExportBotMigrationRequest,
  signal?: AbortSignal,
): Promise<ExportBotMigrationResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.exportMigration,
    {
      botId: request.botId,
      targetEnvironmentId: request.targetEnvironmentId,
      targetRuntime: request.targetRuntime,
      ...(request.activeTaskMode !== undefined && { activeTaskMode: request.activeTaskMode }),
      ...(request.checkOnly !== undefined && { checkOnly: request.checkOnly }),
      ...(request.migrationId !== undefined && { migrationId: request.migrationId }),
      ...(request.encryptionKeyBase64Url !== undefined && {
        encryptionKeyBase64Url: request.encryptionKeyBase64Url,
      }),
    },
    signal,
  );
  return exportBotMigrationResponseSchema.parse(raw);
}

/** Imports an E2E-encrypted Bot migration bundle atomically into the destination environment. */
export async function importBotMigration(
  transport: BotApiTransport,
  request: ImportBotMigrationRequest,
  signal?: AbortSignal,
): Promise<ImportBotMigrationResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.importMigration,
    {
      migrationId: request.migrationId,
      botId: request.botId,
      sourceEnvironmentId: request.sourceEnvironmentId,
      targetRuntime: request.targetRuntime,
      ciphertext: request.ciphertext,
      contentHash: request.contentHash,
      keyBase64Url: request.keyBase64Url,
    },
    signal,
  );
  return importBotMigrationResponseSchema.parse(raw);
}

/**
 * Consume the NDJSON `/api/bots/stream` response line-by-line with strict Zod validation
 * and a hard per-line byte limit (fails closed on overflow or malformed JSON).
 */
export async function streamBots(
  transport: BotApiTransport,
  options: {
    readonly botId?: string | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly onEvent: (event: BotStreamEvent) => void;
  },
): Promise<void> {
  const response = await transport.openStream(
    BOT_API_PATHS.stream,
    options.botId ? { botId: options.botId } : {},
    options.signal,
  );
  if (!response.ok || !response.body) {
    throw new Error(`Bot stream rejected with status ${response.status}.`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      if (buffer.length > MAX_BOT_STREAM_LINE_BYTES) {
        throw new Error("Bot stream event line exceeded maximum allowed size.");
      }
      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex >= 0) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (line.length > 0) {
          const parsed = botStreamEventSchema.parse(JSON.parse(line));
          options.onEvent(parsed);
        }
        newlineIndex = buffer.indexOf("\n");
      }
    }
    const trailing = (buffer + decoder.decode()).trim();
    if (trailing.length > 0) {
      throw new Error("Bot stream terminated with an incomplete NDJSON frame.");
    }
  } finally {
    reader.releaseLock();
  }
}

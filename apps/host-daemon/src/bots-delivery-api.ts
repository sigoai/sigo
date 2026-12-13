import type { ServerResponse } from "node:http";

import {
  BOT_API_PATHS,
  getProofDiffRequestSchema,
  isLoopbackPreviewUrl,
  listDeliveryProofsRequestSchema,
  openLivePreviewRequestSchema,
  submitDeliveryProofRequestSchema,
} from "@sigo/bots/contract";
import { BotServiceError } from "@sigo/bots/server";

import type { BotRuntimeApiOptions } from "./api-context.ts";
import type { BotScopeRoute } from "./bot-route-auth.ts";
import { createBotScopeRoute } from "./bot-route-auth.ts";
import { reject, send } from "./http-io.ts";

function handleDeliveryError(response: ServerResponse, error: unknown): void {
  if (error instanceof BotServiceError) {
    if (error.code === "bot_not_found" || error.code === "task_not_found") {
      return reject(response, 404, error.code);
    }
    return reject(response, 400, error.code);
  }
  throw error;
}

async function handleSubmitDelivery(
  response: ServerResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = submitDeliveryProofRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  try {
    const submitted = options.bots.submitDeliveryProof(parsed.data);
    return send(response, 200, submitted);
  } catch (error) {
    return handleDeliveryError(response, error);
  }
}

async function handleListProofs(
  response: ServerResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = listDeliveryProofsRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  if (!options.bots.getBot(parsed.data.botId)) return reject(response, 404, "bot_not_found");
  return send(response, 200, {
    proofs: options.bots.listDeliveryProofs(parsed.data.botId, parsed.data.taskId),
  });
}

async function handleGetProofDiff(
  response: ServerResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = getProofDiffRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  const proof = options.bots.getDeliveryProof(parsed.data.proofId);
  if (!proof || proof.botId !== parsed.data.botId) {
    return reject(response, 404, "proof_not_found");
  }
  const files = parsed.data.filePath
    ? proof.files.filter((file) => file.path === parsed.data.filePath)
    : proof.files;
  return send(response, 200, {
    proofId: proof.id,
    taskNumber: proof.taskNumber,
    title: proof.title,
    additions: proof.additions,
    deletions: proof.deletions,
    totalFiles: proof.totalFiles,
    files,
  });
}

async function handleOpenOrWakePreview(
  response: ServerResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
  actorId: string,
  forceWake: boolean,
): Promise<void> {
  const parsed = openLivePreviewRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");

  let proof = options.bots.getDeliveryProof(parsed.data.proofId);
  if (!proof || proof.botId !== parsed.data.botId) {
    return send(response, 200, { ok: false, reason: "not_found" });
  }

  const shouldWake = forceWake || parsed.data.wake === true;
  if (proof.preview.state === "unavailable") {
    return send(response, 200, {
      ok: false,
      reason: "not_previewable",
      ...(proof.preview.note !== undefined && { note: proof.preview.note }),
    });
  }

  if (proof.preview.state === "asleep") {
    if (!shouldWake) {
      return send(response, 200, {
        ok: false,
        reason: "asleep",
        ...(proof.preview.note !== undefined && { note: proof.preview.note }),
      });
    }
    const woken = await options.livePreview.wake({
      botId: proof.botId,
      proofId: proof.id,
    });
    if (!woken) {
      return send(response, 200, {
        ok: false,
        reason: "wake_failed",
        note: "Environment could not be woken right now. Try again shortly.",
      });
    }
    const updated = options.bots.updateProofPreviewState(proof.botId, proof.id, {
      state: "ready",
      note: "End-to-end encrypted, opens only on your trusted devices",
    });
    if (updated) {
      proof = updated.proof;
    }
  }

  const targetUrl = proof.preview.targetUrl;
  if (!targetUrl || !isLoopbackPreviewUrl(targetUrl)) {
    return send(response, 200, {
      ok: false,
      reason: "invalid_target",
      note: "Preview target must be a local environment service.",
    });
  }

  const title = proof.preview.title ?? `Live preview · #${proof.taskNumber}`;
  const grant = options.livePreview.issueGrant({
    proofId: proof.id,
    botId: proof.botId,
    title,
    targetUrl,
    actorId,
  });
  if (!grant) {
    return send(response, 200, {
      ok: false,
      reason: "invalid_target",
      note: "Preview target must be a local environment service.",
    });
  }

  return send(response, 200, {
    ok: true,
    proofId: proof.id,
    title,
    state: "ready",
    grantToken: grant.grantToken,
    redeemPath: grant.redeemPath,
    ...(grant.previewOrigin !== undefined && { previewOrigin: grant.previewOrigin }),
    expiresAt: grant.expiresAt,
  });
}

/** Dedicated Host daemon routes for Delivery evidence (`Proof`) and view-only diffs (SIGO-373). */
export const BOT_DELIVERY_ROUTES: Readonly<Record<string, BotScopeRoute>> = {
  [BOT_API_PATHS.submitDelivery]: createBotScopeRoute((_req, res, options, body) =>
    handleSubmitDelivery(res, options, body),
  ),
  [BOT_API_PATHS.listProofs]: createBotScopeRoute((_req, res, options, body) =>
    handleListProofs(res, options, body),
  ),
  [BOT_API_PATHS.getProofDiff]: createBotScopeRoute((_req, res, options, body) =>
    handleGetProofDiff(res, options, body),
  ),
};

/** Authenticated Live Preview routes for Delivery evidence; they also need the Live Preview listener (ADR-0049 decision 8). */
export const LIVE_PREVIEW_ROUTES: Readonly<Record<string, BotScopeRoute>> = {
  [BOT_API_PATHS.openPreview]: createBotScopeRoute((_req, res, options, body, access) =>
    handleOpenOrWakePreview(res, options, body, access.actorId, false),
  ),
  [BOT_API_PATHS.wakePreview]: createBotScopeRoute((_req, res, options, body, access) =>
    handleOpenOrWakePreview(res, options, body, access.actorId, true),
  ),
};

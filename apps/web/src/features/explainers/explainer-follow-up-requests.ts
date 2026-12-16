import {
  EXPLAINERS_PATH,
  explainerVersionSchema,
  followUpAuthorizationBytes,
  followUpAuthorizationPath,
  followUpAuthorizationResponseSchema,
  followUpHash,
  followUpLaunchSource,
  followUpSchema,
  followUpSigningBytes,
  normalizeFollowUpSignature,
  type ExplainerOrigin,
  type ExplainerVersion,
  type FollowUp,
  type FollowUpCommentQuote,
  type FollowUpIntent,
  type FollowUpKind,
  type FollowUpLaunch,
  type FollowUpResponder,
  type SelectionAnchor,
  type SignedFollowUp,
} from "@sigo/explainers/contract";
import { z } from "zod";

import type { AccountTransport } from "../account/account-transport.ts";
import { devicePublicKey } from "../environment/device-key.ts";
import { environmentClient } from "../environment/environment-api.ts";
import { canUseWebLease, type WebAccessLease } from "../security/access-scopes.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import type { FollowUpComputer, useFollowUpComputers } from "./use-explainer-follow-ups.ts";

export interface AccountFollowUpAccess {
  origin: string;
  accountId: string;
  lease: WebAccessLease;
  transport: AccountTransport;
}

export function authorizedFollowUpAccess(
  access: ReturnType<typeof useExplainerAccess>,
): AccountFollowUpAccess {
  const { origin, accountId, transport, lease } = access;
  if (!origin || !accountId || !transport || !lease || !canUseWebLease(lease))
    throw new Error("Sign in to access follow-ups.");
  return { origin, accountId, transport, lease };
}

export function followUpQueueRequest(
  access: AccountFollowUpAccess,
  id: string,
  operation: {
    signal?: AbortSignal | undefined;
    suffix?: string;
    body?: unknown;
  } = {},
): Promise<Response> {
  const { signal, suffix = "", body } = operation;
  const init = {
    signal: signal ? AbortSignal.any([access.lease.signal, signal]) : access.lease.signal,
  };
  const url = new URL(`${EXPLAINERS_PATH}/${id}/follow-ups${suffix}`, access.origin);
  return access.transport.fetch(
    new Request(url, {
      ...init,
      ...(body !== undefined && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    }),
  );
}

const authorizationErrorSchema = z.object({ code: z.string() });

async function signFollowUp(
  accountId: string,
  keys: CryptoKeyPair,
  input: FollowUpIntent & Pick<SignedFollowUp, "launch" | "expectedResponder">,
): Promise<SignedFollowUp> {
  const publicKey = await devicePublicKey(keys);
  const bytes = followUpSigningBytes(accountId, input);
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    keys.privateKey,
    bytes,
  );
  return { ...input, publicKey, signature: normalizeFollowUpSignature(signature) };
}

export async function resolveVersionOrigin(
  access: AccountFollowUpAccess,
  id: string,
  version: number,
  displayed: ExplainerVersion | undefined,
): Promise<ExplainerOrigin | undefined> {
  if (displayed && displayed.id === id && displayed.version === version) return displayed.origin;
  const url = new URL(`${EXPLAINERS_PATH}/${id}/versions/${version}`, access.origin);
  const response = await access.transport.fetch(
    new Request(url, {
      signal: AbortSignal.any([access.lease.signal, AbortSignal.timeout(8_000)]),
    }),
  );
  if (!response.ok)
    throw new Error("Couldn't verify the source version for this follow-up. Try again.");
  return explainerVersionSchema.parse(await response.json()).origin;
}

function authorizationFailureMessage(computerName: string, code: string | undefined): string {
  if (code === "root_not_found")
    return `${computerName} doesn't have a matching checkout of this repository.`;
  if (code === "not_found") return `${computerName} doesn't have the source commit for this page.`;
  if (code === "device_revoked" || code === "permission_denied")
    return `This device isn't authorized to run follow-ups on ${computerName}.`;
  return `Couldn't authorize this follow-up on ${computerName}. Try again.`;
}

async function authorizeFollowUpLaunch(
  access: AccountFollowUpAccess,
  directory: ReturnType<typeof useFollowUpComputers>,
  computer: FollowUpComputer,
  intent: FollowUpIntent,
  origin: ExplainerOrigin | undefined,
): Promise<FollowUpLaunch> {
  const source = followUpLaunchSource(origin);
  if (!source)
    throw new Error(
      "This explainer doesn't have a verified repository identity for another computer.",
    );
  if (!computer.online)
    throw new Error(
      `${computer.name} is offline. Try again when it is online to verify the repository.`,
    );
  if (!directory.service || !directory.relay)
    throw new Error(`Couldn't reach ${computer.name} to authorize this follow-up.`);
  const intentDigest = await followUpHash(followUpAuthorizationBytes(access.accountId, intent));
  const client = environmentClient({
    via: "relay",
    service: directory.service,
    account: directory.relay,
    environmentId: computer.id,
  });
  const release = client.retainRoute?.();
  try {
    const response = await client.api.post(followUpAuthorizationPath, {
      json: { accountId: access.accountId, intentDigest, ...source },
      signal: AbortSignal.any([access.lease.signal, AbortSignal.timeout(11_000)]),
      retry: 0,
      timeout: 11_000,
      throwHttpErrors: false,
    });
    const value: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const parsedError = authorizationErrorSchema.safeParse(value);
      throw new Error(
        authorizationFailureMessage(
          computer.name,
          parsedError.success ? parsedError.data.code : undefined,
        ),
      );
    }
    const { capability } = followUpAuthorizationResponseSchema.parse(value);
    return { capability, ...source };
  } finally {
    release?.();
  }
}

export type QueueChange =
  | {
      kind: "enqueue";
      body: ExplainerVersion;
      computer: FollowUpComputer;
      directory: ReturnType<typeof useFollowUpComputers>;
      keys: CryptoKeyPair;
      followUpId: string;
      question: string;
      anchor: SelectionAnchor;
      followUpKind?: FollowUpKind | undefined;
      commentQuotes?: FollowUpCommentQuote[] | undefined;
      expectedResponder?: FollowUpResponder | undefined;
    }
  | {
      kind: "retarget";
      item: FollowUp;
      computer: FollowUpComputer;
      directory: ReturnType<typeof useFollowUpComputers>;
      displayed: ExplainerVersion | undefined;
      keys: CryptoKeyPair;
      expectedResponder?: FollowUpResponder | undefined;
    }
  | {
      kind: "reply";
      item: FollowUp;
      reply: string;
      computer: FollowUpComputer;
      directory: ReturnType<typeof useFollowUpComputers>;
      displayed: ExplainerVersion | undefined;
      keys: CryptoKeyPair;
      expectedResponder?: FollowUpResponder | undefined;
    }
  | { kind: "withdraw"; item: FollowUp };

export async function writeFollowUp(
  access: AccountFollowUpAccess,
  id: string,
  change: QueueChange,
): Promise<FollowUp> {
  let response;
  if (change.kind === "withdraw") {
    const { followUpId, revision } = change.item;
    response = await followUpQueueRequest(access, id, {
      suffix: `/${followUpId}/withdraw`,
      body: { revision },
    });
  } else if (change.kind === "retarget" || change.kind === "reply") {
    const {
      id: itemId,
      followUpId,
      version,
      htmlDigest,
      sourceNoteDigest,
      anchor,
      question,
      revision,
      kind: itemKind,
      commentQuotes,
      requiresRetargetAuthorization,
    } = change.item;
    const intent: FollowUpIntent = {
      id: itemId,
      followUpId,
      version,
      htmlDigest,
      sourceNoteDigest,
      anchor,
      question: change.kind === "reply" ? change.reply.trim() : question,
      revision: revision + 1,
      environmentId: change.computer.id,
      ...(itemKind && { kind: itemKind }),
      ...(commentQuotes?.length && { commentQuotes }),
    };
    const origin = await resolveVersionOrigin(access, id, version, change.displayed);
    const needsAuthorization = Boolean(
      (change.kind === "retarget" && requiresRetargetAuthorization) ||
      (origin?.environmentId && origin.environmentId !== change.computer.id),
    );
    const launch = needsAuthorization
      ? await authorizeFollowUpLaunch(access, change.directory, change.computer, intent, origin)
      : undefined;
    const signed = await signFollowUp(access.accountId, change.keys, {
      ...intent,
      ...(launch && { launch }),
      ...(change.expectedResponder && { expectedResponder: change.expectedResponder }),
    });
    const suffix = change.kind === "reply" ? `/${followUpId}/reply` : `/${followUpId}/retarget`;
    response = await followUpQueueRequest(access, id, { suffix, body: signed });
  } else {
    const { version, html, sourceNote, origin } = change.body;
    const [htmlDigest, sourceNoteDigest] = await Promise.all([
      followUpHash(html),
      followUpHash(sourceNote),
    ]);
    const intent: FollowUpIntent = {
      id,
      version,
      htmlDigest,
      sourceNoteDigest,
      revision: 1,
      environmentId: change.computer.id,
      followUpId: change.followUpId,
      question: change.question,
      anchor: change.anchor,
      ...(change.followUpKind && { kind: change.followUpKind }),
      ...(change.commentQuotes?.length && { commentQuotes: change.commentQuotes }),
    };
    const needsAuthorization = Boolean(
      origin?.environmentId && origin.environmentId !== change.computer.id,
    );
    const launch = needsAuthorization
      ? await authorizeFollowUpLaunch(access, change.directory, change.computer, intent, origin)
      : undefined;
    const signed = await signFollowUp(access.accountId, change.keys, {
      ...intent,
      ...(launch && { launch }),
      ...(change.expectedResponder && { expectedResponder: change.expectedResponder }),
    });
    response = await followUpQueueRequest(access, id, { body: signed });
  }
  if (!response.ok) throw new Error("Couldn't save the follow-up. Try again.");
  return followUpSchema.parse(await response.json());
}

import {
  EXPLAINERS_PATH,
  explainerVersionSchema,
  followUpAuthorizationBytes,
  followUpAuthorizationPath,
  followUpAuthorizationResponseSchema,
  followUpHash,
  followUpLaunchSource,
  followUpListSchema,
  followUpSchema,
  followUpSigningBytes,
  normalizeFollowUpSignature,
  type ExplainerOrigin,
  type ExplainerVersion,
  type FollowUp,
  type FollowUpIntent,
  type FollowUpLaunch,
  type FollowUpResponder,
  type SelectionAnchor,
  type SignedFollowUp,
} from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { useBrowserAccountEnvironments } from "../account/account-session.ts";
import { useAccountScope, type AccountTransport } from "../account/account-transport.ts";
import { hostRelayAccount } from "../desktop/host-relay-account.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useDesktopEnvironments } from "../desktop/use-desktop.ts";
import { devicePublicKey } from "../environment/device-key.ts";
import { environmentClient } from "../environment/environment-api.ts";
import { browserRelayAccount } from "../environment/remote-connection.ts";
import { canUseWebLease, type WebAccessLease } from "../security/access-scopes.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import { resolveFollowUpDevice } from "./explainer-device-trust.ts";

export function useFollowUpComputers(enabled: boolean) {
  const { host, service } = useAccountScope();
  const bridge = useDesktopBridge();
  const browser = useBrowserAccountEnvironments(enabled && !host ? service : undefined);
  const desktop = useDesktopEnvironments(enabled && host);
  const computers = (host ? desktop : browser).data?.environments ?? [];
  const relay = host ? bridge && hostRelayAccount(bridge) : service && browserRelayAccount(service);
  return { service, relay, computers };
}

export type FollowUpComputer = ReturnType<typeof useFollowUpComputers>["computers"][number];

function followUpDeviceQueryOptions(
  access: ReturnType<typeof useExplainerAccess>,
  directory: ReturnType<typeof useFollowUpComputers>,
  computer: FollowUpComputer | undefined,
) {
  const { service, relay } = directory;
  const { origin, accountId, lease } = access;
  return {
    queryKey: queryKeys.service(
      origin ?? "",
      "explainer-follow-up-trust",
      accountId ?? "",
      computer?.id ?? "",
      computer?.online ?? false,
      computer?.generation ?? "",
    ),
    enabled: Boolean(service && relay && origin && accountId && computer && lease),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      computer ? resolveFollowUpDevice(access, directory, computer, signal) : Promise.resolve(null),
  };
}

export function useFollowUpDevice(
  access: ReturnType<typeof useExplainerAccess>,
  directory: ReturnType<typeof useFollowUpComputers>,
  computer: FollowUpComputer | undefined,
) {
  return useQuery(followUpDeviceQueryOptions(access, directory, computer));
}

export function useFollowUpReplyDevices(
  access: ReturnType<typeof useExplainerAccess>,
  directory: ReturnType<typeof useFollowUpComputers>,
  computers: readonly FollowUpComputer[],
): ReadonlyMap<string, CryptoKeyPair | null> {
  const results = useQueries({
    queries: computers.map((computer) => followUpDeviceQueryOptions(access, directory, computer)),
  });
  const map = new Map<string, CryptoKeyPair | null>();
  computers.forEach((computer, index) => {
    const data = results[index]?.data;
    if (data !== undefined) map.set(computer.id, data);
  });
  return map;
}

interface AccountFollowUpAccess {
  origin: string;
  accountId: string;
  lease: WebAccessLease;
  transport: AccountTransport;
}

function authorizedAccess(access: ReturnType<typeof useExplainerAccess>): AccountFollowUpAccess {
  const { origin, accountId, transport, lease } = access;
  if (!origin || !accountId || !transport || !lease || !canUseWebLease(lease))
    throw new Error("Sign in to access follow-ups.");
  return { origin, accountId, transport, lease };
}

function queueRequest(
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

type QueueChange =
  | {
      kind: "enqueue";
      body: ExplainerVersion;
      computer: FollowUpComputer;
      directory: ReturnType<typeof useFollowUpComputers>;
      keys: CryptoKeyPair;
      followUpId: string;
      question: string;
      anchor: SelectionAnchor;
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

async function writeFollowUp(
  access: AccountFollowUpAccess,
  id: string,
  change: QueueChange,
): Promise<FollowUp> {
  let response;
  if (change.kind === "withdraw") {
    const { followUpId, revision } = change.item;
    response = await queueRequest(access, id, {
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
    response = await queueRequest(access, id, { suffix, body: signed });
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
    response = await queueRequest(access, id, { body: signed });
  }
  if (!response.ok) throw new Error("Couldn't save the follow-up. Try again.");
  return followUpSchema.parse(await response.json());
}

export function useExplainerFollowUps(access: ReturnType<typeof useExplainerAccess>, id: string) {
  const queryClient = useQueryClient();
  const queryKey = queryKeys.service(
    access.origin ?? "",
    "explainer-follow-ups",
    access.accountId ?? "",
    id,
  );
  const list = useQuery({
    queryKey,
    enabled: Boolean(access.enabled && access.transport),
    staleTime: 10_000,
    refetchInterval: 10_000,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const response = await queueRequest(authorizedAccess(access), id, { signal });
      if (!response.ok) throw new Error("Couldn't open follow-ups.");
      return followUpListSchema.parse(await response.json());
    },
  });
  function updateFollowUpCache(item: FollowUp) {
    if (!access.lease || !canUseWebLease(access.lease)) return;
    queryClient.setQueryData(queryKey, (prior: { items: FollowUp[] } | undefined) => {
      const items = prior?.items ?? [];
      return {
        items: [...items.filter(({ followUpId }) => followUpId !== item.followUpId), item].sort(
          (a, b) => a.createdAt - b.createdAt,
        ),
      };
    });
    void queryClient.invalidateQueries({ queryKey });
  }
  const mutation = useMutation({
    mutationFn: (change: QueueChange) => writeFollowUp(authorizedAccess(access), id, change),
    onSuccess: updateFollowUpCache,
    retry: false,
  });
  const markRead = useMutation({
    mutationFn: async (followUpId: string) => {
      const response = await queueRequest(authorizedAccess(access), id, {
        suffix: `/${followUpId}/read`,
        body: {},
      });
      if (!response.ok) throw new Error("Couldn't mark follow-up as read.");
      return followUpSchema.parse(await response.json());
    },
    onSuccess: updateFollowUpCache,
    retry: false,
  });
  return { list, mutation, markRead };
}

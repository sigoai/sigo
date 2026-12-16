import {
  followUpHash,
  followUpSigningBytes,
  normalizeFollowUpSignature,
} from "@sigo/explainers/contract";
import {
  EXPLAINERS_PATH,
  followUpListSchema,
  followUpSchema,
  type ExplainerVersion,
  type FollowUp,
  type FollowUpIntent,
  type SelectionAnchor,
  type SignedFollowUp,
} from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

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
import { followUpDevice } from "./explainer-device-trust.ts";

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

export function useFollowUpDevice(
  access: ReturnType<typeof useExplainerAccess>,
  directory: ReturnType<typeof useFollowUpComputers>,
  computer: FollowUpComputer | undefined,
) {
  const { service, relay } = directory;
  const { origin, accountId, lease } = access;
  return useQuery({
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
    queryFn: async ({ signal }) => {
      if (
        !service ||
        !relay ||
        !origin ||
        !accountId ||
        !computer ||
        !lease ||
        !canUseWebLease(lease)
      )
        return null;
      const client = environmentClient({
        via: "relay",
        service,
        account: relay,
        environmentId: computer.id,
      });
      return (
        (await followUpDevice(
          {
            origin,
            accountId,
            environmentId: computer.id,
            generation: computer.generation ?? computer.linkedAt.toISOString(),
          },
          computer.online,
          client,
          AbortSignal.any([signal, lease.signal]),
        )) ?? null
      );
    },
  });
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

async function signFollowUp(
  accountId: string,
  keys: CryptoKeyPair,
  input: FollowUpIntent,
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

type QueueChange =
  | {
      kind: "enqueue";
      body: ExplainerVersion;
      environmentId: string;
      keys: CryptoKeyPair;
      followUpId: string;
      question: string;
      anchor: SelectionAnchor;
    }
  | { kind: "retarget"; item: FollowUp; environmentId: string; keys: CryptoKeyPair }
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
  } else if (change.kind === "retarget") {
    const { followUpId, revision, createdAt: _createdAt, status: _status, ...rest } = change.item;
    const signed = await signFollowUp(access.accountId, change.keys, {
      ...rest,
      followUpId,
      revision: revision + 1,
      environmentId: change.environmentId,
    });
    response = await queueRequest(access, id, { suffix: `/${followUpId}/retarget`, body: signed });
  } else {
    const { version, html, sourceNote } = change.body;
    const [htmlDigest, sourceNoteDigest] = await Promise.all([
      followUpHash(html),
      followUpHash(sourceNote),
    ]);
    const signed = await signFollowUp(access.accountId, change.keys, {
      id,
      version,
      htmlDigest,
      sourceNoteDigest,
      revision: 1,
      environmentId: change.environmentId,
      followUpId: change.followUpId,
      question: change.question,
      anchor: change.anchor,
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
  const mutation = useMutation({
    mutationFn: (change: QueueChange) => writeFollowUp(authorizedAccess(access), id, change),
    onSuccess(item) {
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
    },
    retry: false,
  });
  return { list, mutation };
}

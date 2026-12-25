import {
  FollowUpResponderKind,
  isDaemonRpcError,
  SourceComparisonService,
} from "@sigo/daemon-protocol";
import {
  EXPLAINERS_PATH,
  explainerVersionSchema,
  followUpAuthorizationBytes,
  followUpLaunchSource,
  followUpListSchema,
  followUpSchema,
  type ExplainerOrigin,
  type ExplainerVersion,
  type FollowUp,
  type FollowUpCommentQuote,
  type FollowUpIntent,
  type FollowUpKind,
  type FollowUpLaunch,
  type FollowUpResponder,
  type FollowUpResponderProbeResponse,
  type SelectionAnchor,
} from "@sigo/explainers/contract";
import { workbenchComputers } from "@sigo/relay/contract";
import { queryKeys } from "@sigo/state/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";

import { accountApi } from "../account/account-api.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { trustedExplainerDevice, type FollowUpComputer } from "./explainer-follow-up-device.ts";
import {
  mobileFollowUpDigest,
  signMobileExplainerFollowUp,
} from "./explainer-follow-up-signing.ts";
import {
  mobileExplainerBearer,
  mobileExplainerRequest,
  type MobileExplainerAccess,
} from "./explainer-request.ts";

const AUTHORIZATION_DEADLINE_MS = 11_000;
const PROBE_DEADLINE_MS = 6_000;

export async function resolveMobileVersionOrigin(
  access: MobileExplainerAccess,
  id: string,
  version: number,
  displayed: ExplainerVersion | undefined,
  signal: AbortSignal,
): Promise<ExplainerOrigin | undefined> {
  if (displayed && displayed.id === id && displayed.version === version) return displayed.origin;
  const response = await mobileExplainerRequest(
    access,
    `${EXPLAINERS_PATH}/${id}/versions/${version}`,
    { signal },
  );
  if (!response.ok)
    throw new Error("Could not verify the source version for this follow-up. Try again.");
  return explainerVersionSchema.parse(await response.json()).origin;
}

async function authorizeMobileFollowUpLaunch(
  access: MobileExplainerAccess,
  computer: FollowUpComputer,
  intent: FollowUpIntent,
  origin: ExplainerOrigin | undefined,
  signal: AbortSignal,
): Promise<FollowUpLaunch> {
  const source = followUpLaunchSource(origin);
  if (!source)
    throw new Error(
      "This explainer does not have a verified repository identity for another computer.",
    );
  if (!computer.online)
    throw new Error(
      `${computer.label} is offline. Try again when it is online to verify the repository.`,
    );
  const connection = relayConnectionFor(access.service, computer.id);
  const intentDigest = mobileFollowUpDigest(followUpAuthorizationBytes(access.accountId, intent));
  try {
    const { capability } = await connection.rpc.unary(
      SourceComparisonService.method.authorizeFollowUp,
      { operationId: randomUUID(), accountId: access.accountId, intentDigest, ...source },
      { signal, deadlineMs: AUTHORIZATION_DEADLINE_MS },
    );
    return { capability, ...source };
  } catch (error) {
    signal.throwIfAborted();
    throw authorizationFailure(error, computer.label);
  }
}

function authorizationFailure(error: unknown, label: string): Error {
  if (isDaemonRpcError(error)) {
    if (error.domainCode === "root_not_found")
      return new Error(`${label} does not have a matching checkout of this repository.`);
    if (error.domainCode === "not_found")
      return new Error(`${label} does not have the source commit for this page.`);
    if (error.domainCode === "device_revoked" || error.domainCode === "permission_denied")
      return new Error(`This phone is not authorized to run follow-ups on ${label}.`);
  }
  return new Error(`Could not authorize this follow-up on ${label}. Try again.`);
}

type FollowUpChange =
  | {
      kind: "ask";
      body: ExplainerVersion;
      question: string;
      anchor: SelectionAnchor;
      computer: FollowUpComputer;
      followUpId: string;
      followUpKind?: FollowUpKind | undefined;
      commentQuotes?: FollowUpCommentQuote[] | undefined;
      expectedResponder?: FollowUpResponder | undefined;
    }
  | { kind: "withdraw"; followUp: FollowUp }
  | {
      kind: "retarget";
      followUp: FollowUp;
      computer: FollowUpComputer;
      displayed?: ExplainerVersion | undefined;
      expectedResponder?: FollowUpResponder | undefined;
    }
  | {
      kind: "reply";
      followUp: FollowUp;
      reply: string;
      computer: FollowUpComputer;
      displayed?: ExplainerVersion | undefined;
      expectedResponder?: FollowUpResponder | undefined;
    };

export const mobileFollowUpsKey = (origin: string, accountId: string, id: string) =>
  queryKeys.service(origin, "explainer-follow-ups", accountId, id);

export function useMobileFollowUps(access: MobileExplainerAccess, id: string, enabled: boolean) {
  const client = useQueryClient();
  const key = mobileFollowUpsKey(access.service.origin, access.accountId, id);
  const path = `${EXPLAINERS_PATH}/${id}/follow-ups`;
  const list = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const response = await mobileExplainerRequest(access, path, { signal });
      if (!response.ok) throw new Error("Could not load follow-ups.");
      return followUpListSchema.parse(await response.json()).items;
    },
    enabled,
    retry: false,
    gcTime: 0,
    refetchInterval: enabled ? 5000 : false,
  });
  const change = useMutation({
    retry: false,
    mutationFn: async (input: FollowUpChange) => {
      if (!enabled) throw new Error("Follow-ups are unavailable.");
      const signal = AbortSignal.timeout(12_000);
      let response;
      if (input.kind === "withdraw") {
        const { followUpId, revision } = input.followUp;
        response = await mobileExplainerRequest(access, `${path}/${followUpId}/withdraw`, {
          signal,
          payload: { revision },
        });
      } else {
        const { computer } = input;
        const device = await trustedExplainerDevice(access, computer, signal);
        const intent: FollowUpIntent =
          input.kind === "ask"
            ? {
                id,
                followUpId: input.followUpId,
                revision: 1,
                environmentId: computer.id,
                version: input.body.version,
                htmlDigest: mobileFollowUpDigest(input.body.html),
                sourceNoteDigest: mobileFollowUpDigest(input.body.sourceNote),
                anchor: input.anchor,
                question: input.question.trim(),
                ...(input.followUpKind && { kind: input.followUpKind }),
                ...(input.commentQuotes?.length && { commentQuotes: input.commentQuotes }),
              }
            : {
                id,
                followUpId: input.followUp.followUpId,
                revision: input.followUp.revision + 1,
                environmentId: computer.id,
                version: input.followUp.version,
                htmlDigest: input.followUp.htmlDigest,
                sourceNoteDigest: input.followUp.sourceNoteDigest,
                anchor: input.followUp.anchor,
                question: input.kind === "reply" ? input.reply.trim() : input.followUp.question,
                ...(input.followUp.kind && { kind: input.followUp.kind }),
                ...(input.followUp.commentQuotes?.length && {
                  commentQuotes: input.followUp.commentQuotes,
                }),
              };
        const origin =
          input.kind === "ask"
            ? input.body.origin
            : await resolveMobileVersionOrigin(
                access,
                id,
                input.followUp.version,
                input.displayed,
                signal,
              );
        const needsAuthorization = Boolean(
          (input.kind === "retarget" && input.followUp.requiresRetargetAuthorization) ||
          (origin?.environmentId && origin.environmentId !== computer.id),
        );
        const launch = needsAuthorization
          ? await authorizeMobileFollowUpLaunch(access, computer, intent, origin, signal)
          : undefined;
        const payload = await signMobileExplainerFollowUp(
          access.accountId,
          {
            ...intent,
            ...(launch && { launch }),
            ...(input.expectedResponder && { expectedResponder: input.expectedResponder }),
          },
          device,
        );
        signal.throwIfAborted();
        response = await mobileExplainerRequest(
          access,
          input.kind === "ask"
            ? path
            : input.kind === "reply"
              ? `${path}/${intent.followUpId}/reply`
              : `${path}/${intent.followUpId}/retarget`,
          { signal, payload },
        );
      }
      if (!response.ok) throw new Error("Could not save the follow-up. Refresh and try again.");
      return followUpSchema.parse(await response.json());
    },
    onSuccess: (item) =>
      client.setQueryData<FollowUp[]>(key, (items = []) => [
        ...items.filter(({ followUpId }) => followUpId !== item.followUpId),
        item,
      ]),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  const postComment = useMutation({
    retry: false,
    mutationFn: async ({ followUpId, threadId }: { followUpId: string; threadId: string }) => {
      if (!enabled) throw new Error("Follow-ups are unavailable.");
      const response = await mobileExplainerRequest(access, `${path}/${followUpId}/post-comment`, {
        signal: AbortSignal.timeout(12_000),
        payload: { threadId },
      });
      if (!response.ok) throw new Error("Could not post this answer to the comment.");
      return followUpSchema.parse(await response.json());
    },
    onSuccess: (item) => {
      client.setQueryData<FollowUp[]>(key, (items = []) => [
        ...items.filter(({ followUpId }) => followUpId !== item.followUpId),
        item,
      ]);
      void client.invalidateQueries({
        queryKey: queryKeys.service(access.service.origin, "explainer-comments", access.accountId),
      });
    },
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  return { list, change, postComment };
}

export function useMobileFollowUpResponderProbe(
  access: MobileExplainerAccess,
  computer: FollowUpComputer | undefined,
  origin: ExplainerOrigin | undefined,
  enabled: boolean,
) {
  const terminal = origin?.terminal;
  const conversation = origin?.conversation;
  const matchesOrigin = Boolean(
    enabled &&
    computer?.online &&
    origin?.environmentId === computer.id &&
    terminal &&
    conversation,
  );
  return useQuery({
    queryKey: queryKeys.service(
      access.service.origin,
      "explainer-follow-up-responder",
      access.accountId,
      computer?.id ?? "",
      terminal?.coreId ?? "",
      terminal?.address ?? "",
      conversation?.agent ?? "",
      conversation?.id ?? "",
    ),
    enabled: matchesOrigin,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    queryFn: async ({ signal }): Promise<FollowUpResponderProbeResponse | null> => {
      if (!computer || !terminal || !conversation) return null;
      const { rpc } = relayConnectionFor(access.service, computer.id);
      try {
        const { responder, busy } = await rpc.unary(
          SourceComparisonService.method.probeFollowUpResponder,
          {
            operationId: randomUUID(),
            coreId: terminal.coreId,
            terminalId: terminal.address,
            agent: conversation.agent,
            conversationId: conversation.id,
          },
          { signal, deadlineMs: PROBE_DEADLINE_MS },
        );
        return {
          responder:
            responder === FollowUpResponderKind.ORIGINAL_CONVERSATION
              ? "original-conversation"
              : "new-agent",
          busy,
        };
      } catch (error) {
        // The probe only picks a label; asking still works when the computer cannot answer it.
        if (isDaemonRpcError(error)) return null;
        throw error;
      }
    },
  });
}

export function useMobileFollowUpComputers(access: MobileExplainerAccess, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.service(
      access.service.origin,
      "explainer-follow-up-computers",
      access.accountId,
    ),
    queryFn: async ({ signal }): Promise<FollowUpComputer[]> => {
      const { environments } = await accountApi(access.service, () =>
        mobileExplainerBearer(access),
      ).readEnvironments(signal);
      await mobileExplainerBearer(access);
      signal.throwIfAborted();
      return workbenchComputers(environments, __DEV__).map(
        ({ name, id, linkedAt, online, generation }) => ({
          id,
          label: name,
          linkedAt,
          online,
          generation: generation ?? null,
        }),
      );
    },
    retry: false,
    gcTime: 0,
    refetchInterval: enabled ? 5000 : false,
    enabled,
  });
}

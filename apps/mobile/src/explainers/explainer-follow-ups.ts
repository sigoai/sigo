import {
  EXPLAINERS_PATH,
  followUpListSchema,
  followUpSchema,
  type ExplainerVersion,
  type FollowUp,
  type SelectionAnchor,
} from "@sigo/explainers/contract";
import { queryKeys } from "@sigo/state/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { accountApi } from "../account/account-api.ts";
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

type FollowUpChange =
  | {
      kind: "ask";
      body: ExplainerVersion;
      question: string;
      anchor: SelectionAnchor;
      computer: FollowUpComputer;
      followUpId: string;
    }
  | { kind: "withdraw"; followUp: FollowUp }
  | { kind: "retarget"; followUp: FollowUp; computer: FollowUpComputer };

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
        const intent =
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
                question: input.followUp.question,
              };
        const payload = await signMobileExplainerFollowUp(access.accountId, intent, device);
        signal.throwIfAborted();
        response = await mobileExplainerRequest(
          access,
          input.kind === "ask" ? path : `${path}/${intent.followUpId}/retarget`,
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
  return { list, change };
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
      return environments.map(({ name, id, linkedAt, online, generation }) => ({
        id,
        label: name,
        linkedAt,
        online,
        generation: generation ?? null,
      }));
    },
    retry: false,
    gcTime: 0,
    refetchInterval: enabled ? 5000 : false,
    enabled,
  });
}

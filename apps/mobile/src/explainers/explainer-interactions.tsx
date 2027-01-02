import {
  buildCommentFollowUpPrompt,
  type ExplainerVersion,
  type SelectionAnchor,
  type SharedExplainerVersion,
} from "@sigo/explainers/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { use } from "react";
import { View } from "react-native";

import { Button, Sheet, useSheet, useSheetWith } from "../ui/index.ts";
import { ExplainerAsk, mobileCommentThreadToQuote, type AskSubject } from "./explainer-ask.tsx";
import { useMobileExplainerComments } from "./explainer-comments.ts";
import { MobileExplainerContext } from "./explainer-context.ts";
import { ExplainerCopyButton } from "./explainer-copy-button.tsx";
import { ExplainerDiscussion, type DiscussionSubject } from "./explainer-discussion.tsx";
import { useMobileFollowUpComputers, useMobileFollowUps } from "./explainer-follow-ups.ts";
import { MobileExplainerReaderContent } from "./explainer-reader-content.tsx";
import type { MobileExplainerAccess } from "./explainer-request.ts";
import { ExplainerShareSheet } from "./explainer-share-sheet.tsx";
import {
  useMobileExplainerShare,
  useMobilePublicLink,
  useMobileShareWorkspaces,
  useWorkspaceExplainerLink,
} from "./explainer-sharing.ts";

type Body =
  | { audience: "owner"; version: ExplainerVersion }
  | { audience: "workspace"; version: SharedExplainerVersion };

export function MobileExplainerInteractions({
  access,
  body,
  document,
  documentKey,
  find,
  onUnavailable,
  openTerminal,
}: {
  access: MobileExplainerAccess;
  body: Body;
  document: string;
  documentKey: string;
  find: string;
  onUnavailable: () => void;
  openTerminal?: ((reference: TerminalReference) => void) | undefined;
}) {
  const navigation = use(MobileExplainerContext);
  const ask = useSheetWith<AskSubject>();
  const discussion = useSheetWith<DiscussionSubject, AskSubject>();
  const shareSheet = useSheet<"review">();
  const owner = body.audience === "owner" ? body.version : undefined;
  const shared = body.audience === "workspace" ? body.version : undefined;
  const id = owner?.id ?? shared?.entryId ?? "";
  const workspace = useMobileExplainerShare(access, id, !!owner);
  const currentShare = workspace.share.isSuccess ? workspace.share.data : undefined;
  const share = shared ?? currentShare;
  const followUps = useMobileFollowUps(access, id, !!owner);
  const comments = useMobileExplainerComments(
    access,
    share ? { id: share.entryId, workspaceId: share.workspaceId } : undefined,
  );
  const directory = useMobileFollowUpComputers(access, !!owner);
  const audiences = useMobileShareWorkspaces(access, !!owner || !!shared);
  const publicLink = useMobilePublicLink(access, id, !!owner);
  const sharedWith = audiences.data?.find((item) => item.id === share?.workspaceId);
  const workspaceLink = useWorkspaceExplainerLink(access.service, audiences, shared);
  const workspaceName = sharedWith?.name ?? "Workspace";
  const sharedLabel = shared?.formerMember
    ? `By ${shared.authorName}, former member`
    : workspaceName;
  const questions = owner && followUps.list.isSuccess ? followUps.list.data : [];
  const threads = share && comments.list.isSuccess ? comments.list.data : [];
  const availableComputers = directory.isSuccess ? directory.data : [];
  const count =
    questions.filter(
      ({ status }) => status === "waiting" || status === "active" || status === "needs-you",
    ).length + threads.filter(({ resolvedAt }) => resolvedAt === null).length;
  const publicVersion = publicLink.status.isSuccess
    ? publicLink.status.data?.link?.version
    : undefined;
  const knownAudiences = [
    ...(share ? [workspaceName] : []),
    ...(publicVersion ? [`public v${publicVersion}`] : []),
  ];
  const audience = knownAudiences.length
    ? knownAudiences.join(", ")
    : workspace.share.isSuccess && publicLink.status.isSuccess && publicLink.status.data
      ? "Only you"
      : "Share";
  const shareLabel =
    knownAudiences.length || audience === "Only you" ? `Visible to ${audience}. Share` : "Share";

  function askQuestion(anchor: SelectionAnchor) {
    if (owner) void openAsk({ body: owner, anchor });
  }

  async function openDiscussion(subject: DiscussionSubject) {
    const outcome = await discussion.present(subject);
    if (outcome.status === "confirmed") void openAsk(outcome.value);
  }

  async function openAsk(subject: AskSubject) {
    const outcome = await ask.present(subject);
    if (outcome.status === "confirmed") void openDiscussion({ tab: "follow-ups" });
  }

  async function openShare() {
    const outcome = await shareSheet.present();
    if (outcome.status === "confirmed" && owner) navigation?.open({ id: owner.id, review: true });
  }

  return (
    <>
      <MobileExplainerReaderContent
        key={documentKey}
        document={document}
        find={find}
        version={body.version.version}
        threads={[...questions.filter(({ status }) => status === "waiting"), ...threads]}
        onUnavailable={onUnavailable}
        onAsk={owner ? askQuestion : undefined}
        onComment={share ? (anchor) => void openDiscussion({ tab: "comments", anchor }) : undefined}
      >
        <View className="absolute bottom-3 right-4 flex-row items-center gap-4 rounded-full border border-line-hair bg-surface-card px-4">
          {(owner || share) && (
            <Button
              variant="ghost"
              accessibilityLabel={`Discussion, ${count} open`}
              leftIcon="chatbubble-outline"
              onPress={() => void openDiscussion({ tab: owner ? "follow-ups" : "comments" })}
            >
              {count}
            </Button>
          )}
          {owner ? (
            <Button
              variant="ghost"
              accessibilityLabel={shareLabel}
              onPress={() => void openShare()}
            >
              {audience}
            </Button>
          ) : (
            shared &&
            (workspaceLink.href ? (
              <ExplainerCopyButton
                value={workspaceLink.href}
                copied="Link copied"
                accessibilityLabel="Copy Workspace link"
              >
                {sharedLabel}
              </ExplainerCopyButton>
            ) : workspaceLink.failed ? (
              <Button
                variant="ghost"
                accessibilityLabel="Could not load the Workspace link. Try again"
                onPress={workspaceLink.retry}
              >
                Try again
              </Button>
            ) : (
              <Button variant="ghost" disabled>
                {sharedLabel}
              </Button>
            ))
          )}
        </View>
      </MobileExplainerReaderContent>
      {owner && (
        <>
          <Sheet controller={ask.controller} testID="explainer-ask-sheet">
            {ask.subject && (
              <ExplainerAsk
                access={access}
                subject={ask.subject}
                directory={directory}
                change={followUps.change}
                onSaved={() => ask.controller.confirm(undefined)}
              />
            )}
          </Sheet>
          <Sheet controller={shareSheet} testID="explainer-share-sheet">
            <ExplainerShareSheet
              service={access.service}
              workspace={workspace}
              publicLink={publicLink}
              audiences={audiences}
              openReview={() => shareSheet.confirm("review")}
            />
          </Sheet>
        </>
      )}
      <Sheet controller={discussion.controller} size="large" testID="explainer-discussion-sheet">
        {discussion.subject && (owner || share) && (
          <ExplainerDiscussion
            subject={discussion.subject}
            followUps={owner ? followUps : undefined}
            comments={share ? comments : undefined}
            computers={availableComputers}
            displayed={owner}
            workspace={workspaceName}
            version={body.version.version}
            onRetarget={(followUp) =>
              discussion.controller.confirm({ followUp, ...(owner && { displayed: owner }) })
            }
            openTerminal={openTerminal}
            onAskAboutComment={
              owner && share
                ? (selectedThreads) => {
                    const first = selectedThreads[0];
                    if (!first) return;
                    const commentQuotes = selectedThreads.map((thread) =>
                      mobileCommentThreadToQuote(thread, share.workspaceId, share.entryId),
                    );
                    discussion.controller.confirm({
                      body: owner,
                      anchor: first.anchor,
                      commentQuotes,
                      initialQuestion: buildCommentFollowUpPrompt(commentQuotes),
                      availableComments: threads.map((thread) => ({
                        thread,
                        workspaceId: share.workspaceId,
                        entryId: share.entryId,
                      })),
                    });
                  }
                : undefined
            }
          />
        )}
      </Sheet>
    </>
  );
}

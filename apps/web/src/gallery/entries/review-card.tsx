import type { ReviewStateView, ReviewView } from "@sigo/bots/contract";

import {
  FailedQuestionCard,
  DecisionCardNote,
  LeftoverChangesCard,
  ReviewCard,
  ReviewCardLoading,
  ReviewChanges,
  type DecisionCardPlace,
  type NeedsYouPlace,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";
import { BotDock } from "./bot-dock.tsx";
import { Pressed } from "./pressed.tsx";
import {
  CAUSES,
  CHECKS,
  DIFF,
  failure,
  LEFTOVER,
  LENT_CHANGES,
  NO_REPLY,
  PICTURES,
  RESULT_IN_FOLDER,
  RESULT_ON_BRANCH,
  REVIEW,
  REVIEW_OFFLINE,
} from "./review-card-fixtures.ts";

// ReviewCard and BotDecisionCard (`cause`) boards, decision 0208. The code of each state names the axes of its board.

const noop = () => undefined;
const CHAT: DecisionCardPlace = { kind: "chat" };
const NEEDS_YOU: NeedsYouPlace = {
  kind: "needsYou",
  bot: { name: "Iris", avatar: { seed: 1, tone: 1 } },
  computer: { kind: "cloud" },
  onOpenChat: noop,
  onClose: noop,
};
const SUPERSEDED: ReviewStateView = { state: "superseded", by: 2, onScreen: true, when: "now" };

function Review({
  place = CHAT,
  focused = false,
  fromOutside = false,
  ...part
}: Partial<ReviewView> & {
  readonly place?: DecisionCardPlace;
  readonly focused?: boolean;
  readonly fromOutside?: boolean;
}) {
  return (
    <ReviewCard
      origin={
        fromOutside
          ? {
              conversationId: "group",
              title: "Payout export",
              speaker: "Mei",
              sourceLabel: "#eng (Telegram)",
            }
          : undefined
      }
      onOpenOutside={noop}
      ref={focused ? (card) => card?.focus({ preventScroll: true }) : undefined}
      review={{ ...REVIEW, ...part }}
      botName="Iris"
      place={place}
      onAnswer={noop}
      onOpenChanges={noop}
      onOpenPicture={noop}
      onOpenPreview={noop}
      onShowNewer={noop}
    />
  );
}

function ReviewCardGallery() {
  const inPreview = CHECKS.unverified.map((item) =>
    item.verdict === "not_verified"
      ? {
          ...item,
          inPreview: true,
          reason: "No check covers this. Turn on VoiceOver in the preview.",
        }
      : item,
  );
  return (
    <div className="flex flex-col gap-6">
      {(["unverified", "met", "notMet", "many", "secondRound", "none"] as const).map((checks) => (
        <GalleryState
          key={checks}
          title="In the conversation"
          code={`platform=desk place=chat state=open checks=${checks}`}
        >
          <Review checklist={CHECKS[checks]} />
        </GalleryState>
      ))}
      <GalleryState
        title="With pictures and a preview"
        code="platform=desk place=chat state=open pictures=true"
      >
        <Review pictures={PICTURES} checklist={inPreview} />
      </GalleryState>
      <GalleryState
        title="Without a repository"
        code="platform=desk place=chat state=open repository=false"
      >
        <Review changes={{ kind: "no_repository" }} />
      </GalleryState>
      <GalleryState
        title="From a Lent terminal"
        code="platform=desk place=chat state=open lent=true"
      >
        <Review changes={LENT_CHANGES} />
      </GalleryState>
      <GalleryState title="Requested in a chat app" code="place=chat state=open asked=true">
        <Review fromOutside />
      </GalleryState>
      <GalleryState title="Nothing changed, and not captured">
        <Review checklist={CHECKS.met} changes={{ kind: "none" }} />
        <Review checklist={CHECKS.met} changes={{ kind: "not_captured" }} />
      </GalleryState>
      <GalleryState title="The first read" code="platform=desk place=chat state=loading">
        <ReviewCardLoading />
      </GalleryState>
      <GalleryState title="From Needs you" code="platform=desk place=needsYou state=open">
        <Review place={NEEDS_YOU} />
      </GalleryState>
      <GalleryState
        title="With the keyboard focus"
        code="platform=desk place=chat state=open focused=true"
      >
        <Review focused />
      </GalleryState>
    </div>
  );
}

function ReviewCardAnswersGallery() {
  const states: readonly (readonly [string, ReviewStateView])[] = [
    ["sending", { state: "open", delivery: { state: "sending", answer: "accept" } }],
    ["notSent", { state: "open", delivery: { state: "not_sent", reason: NO_REPLY } }],
    ["offline", REVIEW_OFFLINE],
    ["offlineNotSent", { ...REVIEW_OFFLINE, notSent: true }],
    ["superseded", SUPERSEDED],
    ["resolved", { state: "accepted", when: "2m" }],
    ["changesRequested", { state: "changes_requested", when: "2m" }],
    ["resolvedElsewhere", { state: "accepted", when: "2m", elsewhere: true }],
    ["supersededLine", { state: "superseded", by: 2, onScreen: false, when: "2m" }],
  ];
  return (
    <div className="flex flex-col gap-6">
      <GalleryState title="Request changes" code="platform=desk place=chat state=note">
        <Pressed
          button={"Request changes\u2026"}
          text="Show the total on the button too, so VoiceOver reads it."
        >
          <Review />
        </Pressed>
      </GalleryState>
      {states.map(([state, review]) => (
        <GalleryState key={state} title="Answer" code={`platform=desk place=chat state=${state}`}>
          <Review review={review} />
        </GalleryState>
      ))}
      {(
        [
          ["resolvedOnBranch", RESULT_ON_BRANCH],
          ["resolvedInFolder", RESULT_IN_FOLDER],
        ] as const
      ).map(([state, resultPlace]) => (
        <GalleryState
          key={state}
          title="Where the result is"
          code={`platform=desk place=chat state=${state}`}
        >
          <Review review={{ state: "accepted", when: "2m" }} resultPlace={resultPlace} />
        </GalleryState>
      ))}
      <GalleryState title="The Task was canceled">
        <Review review={{ state: "expired" }} />
      </GalleryState>
      {(
        [
          ["offline", REVIEW_OFFLINE],
          ["superseded", SUPERSEDED],
        ] as const
      ).map(([state, review]) => (
        <GalleryState
          key={state}
          title="From Needs you"
          code={`platform=desk place=needsYou state=${state}`}
        >
          <Review place={NEEDS_YOU} review={review} />
        </GalleryState>
      ))}
      <GalleryState title="After Accept" code="platform=desk place=chat state=leftover">
        <LeftoverChangesCard leftover={LEFTOVER} place={{ kind: "chat" }} onAnswer={noop} />
      </GalleryState>
      <GalleryState title="After Accept, asked once" code="platform=desk place=chat state=discard">
        <Pressed button={"Discard changes\u2026"}>
          <LeftoverChangesCard leftover={LEFTOVER} place={{ kind: "chat" }} onAnswer={noop} />
        </Pressed>
      </GalleryState>
      <GalleryState title="After Accept, from Needs you">
        <LeftoverChangesCard leftover={LEFTOVER} place={NEEDS_YOU} onAnswer={noop} />
      </GalleryState>
      <GalleryState title="From Needs you, answered elsewhere">
        <DecisionCardNote
          place={NEEDS_YOU}
          title="Fix the login page"
          text={"Accepted r1 \u00b7 Answered elsewhere \u00b7 2m"}
        />
      </GalleryState>
      <GalleryState title="After Accept, computer offline">
        <LeftoverChangesCard
          place={{ kind: "chat" }}
          leftover={{
            ...LEFTOVER,
            state: { state: "offline", computer: { kind: "cloud" }, readAgo: "4 minutes" },
          }}
          onAnswer={noop}
        />
      </GalleryState>
    </div>
  );
}

function ReviewChangesGallery() {
  return (
    <div className="flex flex-col gap-6">
      {(
        [
          ["changes", DIFF],
          ["changesLoading", { state: "loading" }],
          ["changesFailed", { state: "failed", reason: NO_REPLY }],
        ] as const
      ).map(([state, diff]) => (
        <GalleryState key={state} title="Diff" code={`platform=desk place=chat state=${state}`}>
          <ReviewChanges diff={diff} onClose={noop} onShowFile={noop} />
        </GalleryState>
      ))}
    </div>
  );
}

function FailedQuestionGallery() {
  const causes = Object.keys(CAUSES) as (keyof typeof CAUSES)[];
  return (
    <div className="flex flex-col gap-6">
      {causes.map((cause) => (
        <GalleryState
          key={cause}
          title="Failed"
          code={`platform=desk kind=question cause=${cause} state=open`}
        >
          <FailedQuestionCard
            question={failure(cause)}
            botName="Iris"
            place={CHAT}
            onAnswer={noop}
          />
        </GalleryState>
      ))}
      <GalleryState title="Failed, at the bottom of the conversation">
        <BotDock placeholder="Or tell Iris what to do">
          <FailedQuestionCard
            question={failure("lost")}
            botName="Iris"
            place={{ kind: "bottom" }}
            onAnswer={noop}
          />
        </BotDock>
      </GalleryState>
      <GalleryState title="Failed, from Needs you">
        <FailedQuestionCard
          question={failure("lost")}
          botName="Iris"
          place={NEEDS_YOU}
          onAnswer={noop}
        />
      </GalleryState>
    </div>
  );
}

const TOLD = {
  worktree: ["Tell Iris what to do\u2026", "Use the folder on the second disk."],
  gaveUp: [
    "Tell Iris what to try\u2026",
    "Leave the plugin out for now and note it in the README.",
  ],
  lost: ["Tell Iris what to do\u2026", "Start with the tests this time."],
} as const;

function FailedQuestionAnswersGallery() {
  return (
    <div className="flex flex-col gap-6">
      {(["worktree", "gaveUp", "lost"] as const).map((cause) => {
        const card = (state?: Parameters<typeof failure>[1]) => (
          <FailedQuestionCard
            question={failure(cause, state)}
            botName="Iris"
            place={CHAT}
            onAnswer={noop}
          />
        );
        const code = (state: string) => `platform=desk kind=question cause=${cause} state=${state}`;
        const [button, text] = TOLD[cause];
        return (
          <div key={cause} className="flex flex-col gap-6">
            <GalleryState title="Tell the Bot" code={code("note")}>
              <Pressed button={button} text={text}>
                {card()}
              </Pressed>
            </GalleryState>
            <GalleryState title="Cancel Task, asked once" code={code("confirm")}>
              <Pressed button={"Cancel Task\u2026"}>{card()}</Pressed>
            </GalleryState>
            {(["offline", "notSent", "resolved", "resolvedElsewhere", "stale"] as const).map(
              (state) => (
                <GalleryState key={state} title="Answered, or not" code={code(state)}>
                  {card(state)}
                </GalleryState>
              ),
            )}
          </div>
        );
      })}
    </div>
  );
}

export const reviewCardEntries = {
  "review-card": { covers: [ReviewCard, ReviewCardLoading], render: ReviewCardGallery },
  "review-card-answers": {
    covers: [LeftoverChangesCard, DecisionCardNote],
    render: ReviewCardAnswersGallery,
  },
  "review-changes": { covers: [ReviewChanges], render: ReviewChangesGallery },
  "failed-question-card": { covers: [FailedQuestionCard], render: FailedQuestionGallery },
  "failed-question-card-answers": { covers: [], render: FailedQuestionAnswersGallery },
} satisfies GalleryGroup;

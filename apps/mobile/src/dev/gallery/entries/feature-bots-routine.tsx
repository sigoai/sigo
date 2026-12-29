import type { RoutineHit } from "@sigo/routines/contract";
import { View } from "react-native";

import { RoutineDetails } from "../../../bots/bot-routine-detail.tsx";
import { backItem } from "../../../page-header/page-header.ts";
import { PageStack } from "../../../page-header/page-stack.tsx";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

const now = new Date(2026, 11, 23, 9).getTime();
const name = "Check Sentry for new errors";
const reports: readonly RoutineHit["state"][] = [
  {
    kind: "reported",
    report: "One new error since yesterday: the page fails when a cart has no address.",
  },
  { kind: "nothingToReport" },
  { kind: "reported", report: "Two new errors, both from the coupon field." },
  { kind: "nothingToReport" },
  { kind: "reported", report: "One new error: the receipt page is empty in German." },
];
const states: Readonly<Record<string, readonly RoutineHit["state"][]>> = {
  reports,
  working: [{ kind: "working" }, ...reports],
  needsYou: [{ kind: "waiting", reason: "decision" }],
  waitsModel: [{ kind: "waiting", reason: "model" }],
  waitsComputer: [{ kind: "waiting", reason: "offline" }],
  waitsTurn: [{ kind: "waiting", reason: "capacity" }],
  superseded: [{ kind: "superseded" }],
  failed: [
    {
      kind: "failed",
      reason: "The sign-in to Sentry has expired",
      nextStep: "Sign in again, then press Start now or wait for tomorrow.",
    },
  ],
  empty: [],
};
export const routineGalleryEntry: GalleryEntry = {
  component: "RoutineDetails",
  states: Object.entries(states).map(([view, rows]) => ({
    label: "view=" + view,
    render: () => (
      <View style={{ height: 804 }} className="w-full bg-surface-grouped">
        <PageStack header={{ title: name, left: [backItem({ title: "Back", onPress: noop })] }}>
          <RoutineDetails
            bot={{ name: "Iris" }}
            now={now}
            cards={[]}
            computer="MacBook Pro"
            onModel={noop}
            onOpen={noop}
            onStart={noop}
            onToggle={noop}
            onRefresh={noop}
            onWrite={noop}
            online={view !== "waitsComputer"}
            detail={{
              routine: {
                id: "daily",
                botId: "iris",
                environmentId: "studio",
                version: 1,
                name,
                enabled: true,
                canEnable: true,
                disabledReason: null,
                cooldownMs: 0,
                lastNotifiedAt: null,
                lastFiredAt: now,
                nextRunAt: now + 86400000,
                createdAt: now,
                updatedAt: now,
                instructions:
                  "Look at what is new in Sentry since the last time. If an error is small and clear, start a Task for it.",
                trigger: { kind: "schedule", scheduleKind: "cron", cron: "0 1 * * 1-5" },
              },
              hits: rows.map((state, index) => {
                const time = now - ([0, 1, 2, 5, 6][index] ?? index) * 86400000;
                return {
                  state,
                  id: String(index),
                  botId: "iris",
                  routineId: "daily",
                  conversationId: "chat" + index,
                  turnId: "turn" + index,
                  triggerKind: "schedule",
                  triggerSummary: "Weekdays at 9:00",
                  manual: false,
                  tainted: false,
                  pushSuppressedReason: null,
                  scheduledFor: time,
                  createdAt: time,
                  finishedAt: null,
                };
              }),
            }}
          />
        </PageStack>
      </View>
    ),
  })),
};

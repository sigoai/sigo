import type { BotSummary } from "@sigo/bots/contract";
import type { AccountOwnerAsk } from "@sigo/bots/headless";
import { expect, test } from "vitest";

import type { WaitingThing } from "../inbox/waiting.ts";
import { chooseBotsHome, type BotsHomeSources } from "./bots-home.ts";

const bot = (id: string, environmentId = "mac") => ({ id, environmentId }) as BotSummary;
const asks = (botId: string, since: number, environmentId = "mac"): WaitingThing => ({
  kind: "bot_question",
  key: `bot_question/${environmentId}/${botId}`,
  since,
  ask: { botId, environmentId } as AccountOwnerAsk,
});
const agent = { kind: "agent", key: "agent/mac/c/t", since: 1 } as unknown as WaitingThing;

const settled: BotsHomeSources = {
  computers: [{ id: "mac", name: "Studio" }],
  computersFailed: false,
  readable: ["mac"],
  settled: true,
  waiting: [],
  left: undefined,
  bots: [bot("iris"), bot("otto")],
  firstBot: undefined,
  unavailable: [],
  status: "ready",
  isHidden: () => false,
};
const choose = (sources: Partial<BotsHomeSources>) => chooseBotsHome({ ...settled, ...sources });
const page = (botId: string | undefined, environmentId = "mac") => ({
  kind: "open",
  environmentId,
  botId,
});

test("the Bot that has waited longest comes before the one viewed last", () => {
  const left = { environmentId: "mac", botId: "iris" };
  expect(choose({ waiting: [agent, asks("otto", 2), asks("iris", 3)], left })).toEqual(
    page("otto"),
  );
  expect(choose({ waiting: [agent], left })).toEqual(page("iris"));
});

test("a question of a Task without a Bot has no Bot to open", () => {
  expect(choose({ waiting: [asks("", 1), asks("otto", 2)] })).toEqual(page("otto"));
});

test("a Bot that is gone gives way to the first one in the list that is not hidden", () => {
  const gone = { environmentId: "mac", botId: "gone" };
  expect(choose({ left: gone })).toEqual(page("iris"));
  expect(choose({ left: gone, isHidden: ({ id }) => id === "iris" })).toEqual(page("otto"));
  expect(choose({ left: gone, isHidden: () => true })).toEqual(page("iris"));
});

test("nothing is chosen by age or place before the computers have said who waits", () => {
  const left = { environmentId: "mac", botId: "iris" };
  expect(choose({ settled: false, left })).toEqual({ kind: "loading" });
  expect(choose({ settled: false, waiting: [asks("otto", 2)] })).toEqual(page("otto"));
});

test("a computer that does not trust this browser is never opened by itself", () => {
  const left = { environmentId: "vps", botId: "iris" };
  const bots = [bot("iris", "vps"), bot("otto")];
  expect(choose({ left, bots })).toEqual(page("otto"));
  expect(choose({ readable: [], left, bots })).toEqual({
    kind: "locked",
    computer: { id: "mac", name: "Studio" },
  });
  expect(
    choose({ readable: [], waiting: [asks("iris", 1, "vps")], bots: [bot("iris", "vps")] }).kind,
  ).toBe("locked");
  // It left the account.
  expect(choose({ readable: ["vps"], bots: [bot("iris", "vps")] }).kind).toBe("locked");
});

test("the Bot that the first message makes is home while there is no other", () => {
  expect(choose({ bots: [], firstBot: { environmentId: "mac" } })).toEqual(page(undefined));
});

test("a computer that is there but cannot run its Bots says so on its own page", () => {
  const unavailable = [{ environmentId: "mac" }];
  expect(choose({ bots: [], status: "failed", unavailable })).toEqual(page(undefined));
  expect(choose({ bots: [], unavailable })).toEqual(page(undefined));
  // Bots of another computer, or one that has not said yet, come first.
  expect(choose({ bots: [bot("otto")], unavailable })).toEqual(page("otto"));
  expect(choose({ bots: [], status: "loading", unavailable })).toEqual({ kind: "loading" });
  expect(
    choose({
      bots: [],
      firstBot: { environmentId: "vps" },
      readable: ["vps", "mac"],
      computers: [
        { id: "vps", name: "VPS" },
        { id: "mac", name: "Studio" },
      ],
      unavailable,
    }),
  ).toEqual(page(undefined, "vps"));
});

test("says why there is no Bot to open", () => {
  expect(choose({ computers: undefined })).toEqual({ kind: "loading" });
  expect(choose({ computers: undefined, computersFailed: true })).toEqual({ kind: "failed" });
  expect(choose({ computers: [] })).toEqual({ kind: "noComputer" });
  expect(choose({ bots: [], status: "loading" })).toEqual({ kind: "loading" });
  expect(choose({ bots: [], status: "failed" })).toEqual({ kind: "failed" });
  expect(choose({ bots: [] })).toEqual({ kind: "away" });
});

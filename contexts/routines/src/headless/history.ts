import type { RoutineHit } from "../contract.ts";
export function clockTime(ms: number): string {
  const date = new Date(ms);
  return date.getHours() + ":" + String(date.getMinutes()).padStart(2, "0");
}

export function dayLabel(ms: number, now: number): string {
  const date = new Date(ms);
  const today = new Date(now);
  if (today.toDateString() === date.toDateString()) return "Today";
  today.setDate(today.getDate() - 1);
  if (today.toDateString() === date.toDateString()) return "Yesterday";
  today.setDate(today.getDate() + 2);
  if (today.toDateString() === date.toDateString()) return "Tomorrow";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function describeRoutineHit(
  state: RoutineHit["state"],
  bot: string,
  computer: string,
  question: string | undefined,
): { text: string; why?: string } {
  switch (state.kind) {
    case "working":
      return { text: bot + " is working on it" };
    case "reported":
      return { text: state.report };
    case "failed":
      return { text: state.reason, why: state.nextStep };
    case "nothingToReport":
      return { text: "Nothing to report" };
    case "superseded":
      return { text: "A newer one took its place" };
    case "waiting":
      switch (state.reason) {
        case "decision":
          return { text: question ?? bot + " needs your answer" };
        case "model":
          return {
            text: "Waits for a model",
            why: "This starts by itself as soon as the model works.",
          };
        case "capacity":
          return {
            text: "Waits for its turn",
            why:
              bot +
              " is busy in other conversations. This starts by itself when one of them is done.",
          };
        case "paused":
          return { text: "Waits for " + bot, why: "Resume " + bot + " and this starts by itself." };
        case "quota":
          return {
            text: "Waits for more time",
            why: "This starts by itself when the allowance resets.",
          };
        case "offline":
          return {
            text: "Waits for " + computer,
            why: "The computer is offline. Wake it or turn it on, and this starts by itself, once.",
          };
      }
  }
}

export function routineStartBlock(
  bot: string,
  blocked: "model" | "paused" | "quota" | undefined,
  hits: readonly RoutineHit[],
): string | null {
  if (blocked === "paused") return "Resume " + bot + " first.";
  if (blocked === "quota") return "Wait for the allowance to reset.";
  if (blocked === "model") return bot + " needs a model first.";
  for (const { state } of hits) {
    if (state.kind === "working") return bot + " is on it now.";
    if (state.kind === "waiting") {
      switch (state.reason) {
        case "model":
          return bot + " needs a model first.";
        case "capacity":
          return "It starts by itself in a moment.";
        case "decision":
          return "Answer " + bot + " first.";
        case "offline":
          return "Computer offline";
        case "paused":
          return "Resume " + bot + " first.";
        case "quota":
          return "Wait for the allowance to reset.";
      }
    }
  }
  return null;
}

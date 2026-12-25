import { expect, test } from "nsh/test";

import type { ChatCommand } from "./chat-state.ts";
import { completionTrigger, matchingCommands } from "./completions.ts";

const command = (name: string): ChatCommand => ({ name, description: "", hint: "" });

test("a list opens for a command at the start and for a skill at the start of a word", () => {
  expect(completionTrigger("/Mod")).toEqual({ mark: "/", query: "mod", start: 0 });
  expect(completionTrigger("use $play")).toEqual({ mark: "$", query: "play", start: 4 });
  for (const draft of ["", "/model opus", "look at /tmp", "costs 5$", "hello"]) {
    expect(completionTrigger(draft)).toBeNull();
  }
});

test("names that start with the words come first, and other marks stay out", () => {
  const commands = ["/remodel", "/model", "$model", "/compact"].map(command);
  const found = matchingCommands(commands, { mark: "/", query: "mod", start: 0 });
  expect(found.map(({ name }) => name)).toEqual(["/model", "/remodel"]);
});

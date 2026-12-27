import { type App, expect, test } from "nsh/test";

import type { ChatCommands } from "./chat-state.ts";
import { COMMAND_LISTS, listed, notListed } from "./fixtures/chat-command-lists.ts";
import { command, PHASE, status, view } from "./fixtures/chat-samples.ts";
import { FIELD, openChat, SEND } from "./fixtures/open-chat.ts";

const MENU = "id:chat-commands";
const LIST = "id:chat-commands-list";
const { claude, codex } = COMMAND_LISTS;

const openWith = (...lists: readonly ChatCommands[]) => {
  let nth = -1;
  return openChat([{}, {}], {
    readCommands: () => lists[Math.min((nth += 1), lists.length - 1)],
  });
};
/** Puts `text` in the place of what the field holds. */
async function write(app: App, text: string) {
  await app.clear(FIELD);
  await app.type(FIELD, text);
}
async function press(app: App, key: string, times = 1) {
  for (let nth = 0; nth < times; nth += 1) await app.keyboard.press(key);
}
const isChosen = (app: App, name: string) =>
  app.accessibility(`id:chat-command-${name}`)?.selected ?? false;
/** Those of `names` that are drawn, from top to bottom. */
const inOrder = (app: App, names: readonly string[]) =>
  names
    .flatMap((name) => {
      const place = app.layout(`text:${name}`);
      return place ? [{ name, y: place.y }] : [];
    })
    .toSorted((a, b) => a.y - b.y)
    .map(({ name }) => name);

test("`/` shows the groups, the project first, and each row says where it comes from", async () => {
  const { app } = await openWith(claude);
  await app.type(FIELD, "/");
  await app.waitFor("label:/deploy, Project");
  expect(app.accessibility("label:Commands and skills")?.role).toBe("listbox");
  expect(app.shows("[board]")).toBe(true);
  expect(isChosen(app, "/deploy")).toBe(true);
  expect(
    inOrder(app, ["Commands", "/verify-mobile", "/clear", "/design-board", "/deploy", "/compact"]),
  ).toEqual(["/deploy", "/design-board", "/verify-mobile", "Commands", "/clear", "/compact"]);
  expect(app.shows("label:/clear, Built-in")).toBe(true);
});

test("a long hint is cut and leaves the name whole", async () => {
  const hint = "[low|medium|high|xhigh|max] [--fix] [--comment] [--max-findings <n>] [<target>]";
  const { app } = await openWith(
    listed(["/code-review", "builtin", "Review the diff", hint], ["/code-reviex", "builtin", "-"]),
  );
  await app.type(FIELD, "/");
  await app.waitFor("/code-review");
  expect(app.layout("text:/code-review")?.width).toBe(app.layout("text:/code-reviex")?.width);
  expect((app.layout(`text:${hint}`)?.width ?? 0) > 0).toBe(true);
});

test("a description that is cut off is told whole under the pointer, also after another row", async () => {
  const long = "Say in many words what this one does ".repeat(8).trim();
  const { app } = await openWith({
    commands: [command("/long", long), command("/short", "Little")],
    problem: null,
  });
  await app.type(FIELD, "/");
  await app.waitFor("/long");
  for (let time = 0; time < 2; time += 1) {
    await app.hover("id:chat-command-/long");
    const measured = app.count(`text:${long}`);
    await app.waitUntil(() => app.count(`text:${long}`) > measured);
    await app.hover("id:chat-command-/short");
    const fits = app.count("text:Little");
    await app.wait(1000);
    expect([app.count("text:Little"), app.count(`text:${long}`)]).toEqual([fits, 1]);
  }
});

test("typed text gives one ranked list: names first, then what they do", async () => {
  const { app } = await openWith(claude);
  await app.type(FIELD, "/de");
  await app.waitFor("/deep-research");
  expect(app.shows("text:Personal")).toBe(true);
  expect(app.shows("role:header")).toBe(false);
  expect(
    inOrder(app, ["/caveman:caveman", "/model", "/deep-research", "/design-review", "/deploy"]),
  ).toEqual(["/deploy", "/design-review", "/deep-research", "/model", "/caveman:caveman"]);
});

test("the arrow keys go round the list and move it along, and Tab only fills the draft", async () => {
  const { app, done } = await openWith(claude);
  await app.type(FIELD, "/");
  await app.waitFor("/deploy");
  await press(app, "up");
  await app.waitUntil(() => isChosen(app, "/caveman:caveman-review"));
  const list = app.layout(LIST);
  const last = app.layout("id:chat-command-/caveman:caveman-review");
  expect(last && list && last.y + last.height <= list.y + list.height).toBe(true);
  await press(app, "down");
  await app.waitUntil(() => isChosen(app, "/deploy"));
  // The name of the group is back in view with its first row.
  await app.waitUntil(() => (app.layout("label:Project")?.y ?? -1) >= (app.layout(LIST)?.y ?? 0));

  await press(app, "down", 4);
  expect(isChosen(app, "/clear")).toBe(true);
  await press(app, "tab");
  expect(app.value(FIELD)).toBe("/clear ");
  expect(app.shows(MENU)).toBe(false);
  expect(done()).toEqual([]);
});

test("Return runs a built-in command that needs no words, and fills in everything else", async () => {
  const { app, done } = await openWith(
    listed(
      ["/design-review", "project", "Compare"],
      ["/rename", "builtin", "Name this conversation", "<name>"],
      ["/compact", "builtin", "Keep a summary", "[instructions]"],
      ["/status", "builtin", "Show the version"],
    ),
  );
  await write(app, "/design-r");
  await app.waitFor("/design-review");
  await app.submit(FIELD);
  expect(app.value(FIELD)).toBe("/design-review ");
  await write(app, "/ren");
  await app.waitFor("/rename");
  await app.submit(FIELD);
  expect(app.value(FIELD)).toBe("/rename ");
  expect(done()).toEqual([]);

  await write(app, "/comp");
  await app.waitFor("/compact");
  await app.submit(FIELD);
  await app.waitUntil(() => done().length === 1);
  await write(app, "/stat");
  await app.waitFor("/status");
  await app.submit(FIELD);
  await app.waitUntil(() => done().length === 2);
  expect(done()).toEqual([
    ["send", "/compact", [], false],
    ["send", "/status", [], false],
  ]);
  expect(app.value(FIELD)).toBe("");
});

test("another name of a command takes that command", async () => {
  const list = {
    commands: [
      command("/skill-doctor", "What your skills cost"),
      command("/usage", "Show the plan", "", { aliases: ["/cost"] }),
    ],
    problem: null,
  };
  const { app, done } = await openWith(list);
  await app.type(FIELD, "/cost");
  await app.waitFor("/usage");
  expect(inOrder(app, ["/skill-doctor", "/usage"])).toEqual(["/usage", "/skill-doctor"]);
  await app.submit(FIELD);
  await app.waitUntil(() => done().length === 1);
  expect(done()).toEqual([["send", "/usage", [], false]]);
});

test("a row that only its description brought there is taken only after an arrow key", async () => {
  const list = {
    commands: [
      command("/memory", "Edit the settings of memory"),
      command("/hooks", "Settings of hooks"),
    ],
    problem: null,
  };
  const { app, done } = await openWith(list);
  await app.type(FIELD, "/settings");
  await app.waitFor("/memory");
  expect([isChosen(app, "/hooks"), isChosen(app, "/memory")]).toEqual([false, false]);
  await press(app, "tab");
  expect(app.value(FIELD)).toBe("/settings");
  await app.submit(FIELD);
  await app.waitUntil(() => done().length === 1);
  expect(done()).toEqual([["send", "/settings", [], false]]);

  await write(app, "/settings");
  await app.waitFor("/memory");
  await press(app, "up");
  expect(isChosen(app, "/memory")).toBe(true);
  await press(app, "down");
  await press(app, "tab");
  expect(app.value(FIELD)).toBe("/hooks ");
});

test("a list without a highlighted row stands at its top", async () => {
  const many = Array.from({ length: 40 }, (_, at) =>
    command(`/one-${at + 10}`, "Edit the settings"),
  );
  const { app } = await openWith({ commands: many, problem: null });
  await app.type(FIELD, "/one");
  await app.waitFor("/one-10");
  await press(app, "up");
  await app.waitUntil(() => isChosen(app, "/one-49"));
  await write(app, "/settings");
  await app.waitUntil(() => app.layout("id:chat-command-/one-10") !== null);
  const [list, first] = [app.layout(LIST), app.layout("id:chat-command-/one-10")];
  expect(list && first && first.y >= list.y).toBe(true);
});

test("a press takes a row as Return does", async () => {
  const { app, done } = await openWith(claude);
  await app.type(FIELD, "/");
  await app.waitFor("/deploy");
  await app.press("/deploy");
  expect(app.value(FIELD)).toBe("/deploy ");
  await write(app, "/stat");
  await app.press("/status");
  await app.waitUntil(() => done().length === 1);
  expect(done()).toEqual([["send", "/status", [], false]]);
});

test("Escape closes the menu and keeps the text, until another word starts", async () => {
  const { app } = await openWith(claude);
  await app.type(FIELD, "/");
  await app.waitFor("/deploy");
  await press(app, "escape");
  expect(app.shows(MENU)).toBe(false);
  await app.type(FIELD, "st");
  expect(app.value(FIELD)).toBe("/st");
  expect(app.shows(MENU)).toBe(false);
  await write(app, "/st");
  await app.waitFor("/status");
});

test("the full-width slash of a Chinese keyboard opens the menu too", async () => {
  const { app } = await openWith(claude);
  await app.type(FIELD, "\uFF0Fdepl");
  await app.waitFor("/deploy");
  await app.submit(FIELD);
  expect(app.value(FIELD)).toBe("/deploy ");
  await write(app, "see \uFF0Fdepl");
  expect(app.shows(MENU)).toBe(false);
});

test("while an input method composes, its keys take no row and send nothing", async () => {
  const { app, done } = await openWith(claude);
  await app.type(FIELD, "/");
  await app.waitFor("/deploy");
  await app.compose(FIELD, "ni");
  await press(app, "down");
  expect(isChosen(app, "/deploy")).toBe(true);
  await press(app, "enter");
  // Return ends the composition with what was typed.
  expect(app.value(FIELD)).toBe("/ni");
  expect(done()).toEqual([]);
});

test("`$` lists the skills of an agent that writes them so, and is plain text for others", async () => {
  const { app, calls } = await openWith(codex);
  await app.type(FIELD, "look at it and $");
  await app.waitFor("$deploy");
  expect(app.shows("label:Skills")).toBe(true);
  expect(app.shows("/compact")).toBe(false);
  await app.type(FIELD, "de");
  await app.submit(FIELD);
  expect(app.value(FIELD)).toBe("look at it and $deploy ");
  await write(app, "/de");
  await app.waitFor("$deploy");
  expect(app.shows("label:$deploy, Project")).toBe(true);
  expect(calls.length > 0).toBe(true);

  const other = await openWith(claude);
  await other.app.type(FIELD, "costs $de");
  expect(other.app.shows(MENU)).toBe(false);
  await other.app.submit(FIELD);
  await other.app.waitUntil(() => other.done().length === 1);
  expect(other.done()).toEqual([["send", "costs $de", [], false]]);
});

test("another agent in the pane has a list of its own", async () => {
  const other = view(status(PHASE.idle()));
  const state = other.state && { ...other.state, agent: "codex", agentName: "Codex" };
  const lists = [claude, codex];
  const { app } = await openChat([{}, { view: { ...other, state } }], {
    readCommands: () => lists.shift() ?? codex,
  });
  await app.type(FIELD, "/");
  await app.waitFor("/deploy");
  await app.press("Go on");
  await write(app, "$");
  await app.waitFor("$deploy");
  expect(app.shows("/deploy")).toBe(false);
});

test("the menu says that it loads, and Return sends what is written meanwhile", async () => {
  // What runs during the read runs inside it: a step ends once nothing is on its way.
  let meanwhile = async () => {};
  const { app, done } = await openChat([{}], {
    readCommands: async () => {
      const step = meanwhile;
      meanwhile = async () => {};
      await step();
      return claude;
    },
  });
  let loading: readonly boolean[] = [];
  meanwhile = async () => {
    loading = [app.shows("Loading commands and skills"), app.shows("Try again")];
    await app.type(FIELD, "status");
    await app.submit(FIELD);
  };
  await app.type(FIELD, "/");
  await app.waitUntil(() => done().length === 1);
  expect(loading).toEqual([true, false]);
  expect(done()).toEqual([["send", "/status", [], false]]);
  await app.type(FIELD, "/");
  await app.waitFor("/deploy");
});

test("the menu says that nothing fits, and Return sends what is written", async () => {
  const { app, done } = await openWith(claude);
  await app.type(FIELD, "/dpl");
  await app.waitFor("No command or skill matches /dpl.");
  await app.submit(FIELD);
  await app.waitUntil(() => done().length === 1);
  expect(done()).toEqual([["send", "/dpl", [], false]]);
});

test("a list that did not load says why, and is read again only when asked", async () => {
  const { app, calls, done } = await openWith(notListed("It took too long."), claude);
  await app.type(FIELD, "/");
  await app.waitFor("Commands and skills did not load. It took too long.");
  await app.press("Try again");
  await app.waitFor("/deploy");
  expect(calls.length).toBe(2);
  // The keyboard is still in the field.
  await app.keyboard.press("tab");
  expect(app.value(FIELD)).toBe("/deploy ");

  const failed = await openWith(notListed("It took too long."));
  await failed.app.type(FIELD, "/status");
  await failed.app.waitFor("Try again");
  await failed.app.submit(FIELD);
  await failed.app.waitUntil(() => failed.done().length === 1);
  expect(failed.done()).toEqual([["send", "/status", [], false]]);
  expect(done()).toEqual([]);
});

test("Tab is Try again while no list loaded, and the keyboard stays in the field", async () => {
  const { app, calls } = await openWith(notListed("It took too long."), claude);
  await app.type(FIELD, "/");
  await app.waitFor("Try again");
  await press(app, "tab");
  await app.waitFor("/deploy");
  expect(calls.length).toBe(2);
  await press(app, "tab");
  expect(app.value(FIELD)).toBe("/deploy ");
});

test("a terminal without a list has no menu", async () => {
  const { app } = await openWith(notListed("", "unsupported"));
  await app.type(FIELD, "/");
  expect(app.shows(MENU)).toBe(false);
});

test("a newer list keeps the chosen row, and one that fails leaves the list as it is", async () => {
  const newer = listed(
    ["/add-page", "project", "Add a page"],
    ["/deploy", "project", "Ship it"],
    ["/design-board", "project", "Edit a board"],
  );
  let meanwhile = async () => {};
  let answer: ChatCommands = claude;
  const { app } = await openChat([{}], {
    readCommands: async () => {
      await meanwhile();
      return answer;
    },
  });
  await app.type(FIELD, "/");
  await app.waitFor("/deploy");
  await app.clear(FIELD);
  let before = false;
  meanwhile = async () => {
    await press(app, "down");
    before = isChosen(app, "/design-board");
  };
  answer = newer;
  await app.type(FIELD, "/");
  await app.waitFor("/add-page");
  expect([before, isChosen(app, "/design-board")]).toEqual([true, true]);

  meanwhile = async () => {};
  answer = notListed("It took too long.");
  await write(app, "/");
  expect(isChosen(app, "/add-page")).toBe(true);
  expect(app.shows("Try again")).toBe(false);
});

test("a command runs alone and leaves the pictures of the draft", async () => {
  const { app, done } = await openChat([{}], {
    readCommands: () => claude,
    putImage: () => ({ path: "/tmp/1.png", refusal: null }),
  });
  await app.paste(FIELD, {
    files: [new URL("./fixtures/pasted-image.png", import.meta.url).pathname],
  });
  await app.waitFor("label:Picture 1");
  await app.type(FIELD, "/stat");
  await app.waitFor("/status");
  await app.submit(FIELD);
  await app.waitUntil(() => done().length === 2);
  expect(done()[1]).toEqual(["send", "/status", [], false]);
  expect(app.shows("label:Picture 1")).toBe(true);
});

test("an older Host daemon's list has no groups and runs nothing by itself", async () => {
  const older = {
    commands: [command("/status", "Show the version", "", { kind: 0, source: 0 })],
    problem: null,
  };
  const { app, done } = await openWith(older);
  await app.type(FIELD, "/");
  await app.waitFor("/status");
  expect(app.shows("Built-in")).toBe(false);
  await app.submit(FIELD);
  expect(app.value(FIELD)).toBe("/status ");
  expect(done()).toEqual([]);
  await app.press(SEND);
  await app.waitUntil(() => done().length === 1);
});

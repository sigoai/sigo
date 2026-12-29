import { expect, open, test } from "nsh/test";

const APPROVE = "id:request-card-approve";
const DECLINE = "id:request-card-decline";
/** What the computers say while the card is open. */
const SAY = {
  disconnected: "ctrl+alt+x",
  connected: "ctrl+alt+c",
  gone: "ctrl+alt+g",
  newCode: "ctrl+alt+n",
  approved: "ctrl+alt+a",
  denied: "ctrl+alt+d",
} as const;
const CLOSE = "id:request-card-close";
const HELD = "Mini is not connected. You can answer when it is connected again.";

async function openCard(show: "show-device" | "show-operation", before: readonly string[] = []) {
  const calls: unknown[] = [];
  const app = await open("./RequestCard.fixture.tsx", {
    width: 900,
    height: 700,
    platform: "macos",
    modules: {
      "sigo-native": {
        "SigoDevices.approveOn": async (...args: unknown[]) => {
          calls.push(["approve", ...args.slice(0, 3)]);
          return true;
        },
        "SigoDevices.denyOn": async (...args: unknown[]) => {
          calls.push(["deny", ...args]);
          return true;
        },
        "SigoInbox.decideOperationApproval": async (...args: unknown[]) => {
          calls.push(args);
          throw new Error("The connection was lost.");
        },
      },
    },
  });
  for (const step of before) await app.press(`id:${step}`);
  await app.press(`id:${show}`);
  await app.waitFor("id:request-card");
  return { app, calls };
}

test("a device is let in by its code, and the card says how it ended until it is closed", async () => {
  const { app, calls } = await openCard("show-device");
  expect(app.shows("Ada's iPad wants to connect")).toBe(true);
  expect(app.shows("2222-3333")).toBe(true);
  // The card has the keyboard, not one of its answers.
  await app.keyboard.press("enter");
  await app.keyboard.press("space");
  expect(calls).toEqual([]);

  await app.press(APPROVE);
  await app.waitFor("Approved");
  expect(calls).toEqual([["approve", "mini", "tablet", "2222-3333"]]);
  expect(app.shows(APPROVE)).toBe(false);
  await app.press(CLOSE);
  await app.waitUntil(() => !app.shows("id:request-card"));
});

test("signed out, the card of a device says to sign in and answers nothing", async () => {
  const { app, calls } = await openCard("show-device", ["sign-out"]);
  expect(app.shows("id:request-card-sign-in")).toBe(true);
  expect(app.shows(APPROVE)).toBe(false);
  expect(app.shows(DECLINE)).toBe(false);
  expect(calls).toEqual([]);
});

for (const [step, words] of [
  ["approved", "Approved"],
  ["denied", "Denied"],
  ["gone", "No longer waiting for approval"],
  // Another code is another request: the one that was compared is over.
  ["newCode", "No longer waiting for approval"],
] as const) {
  test(`a device that is settled elsewhere says so (${step})`, async () => {
    const { app } = await openCard("show-device");
    await app.keyboard.press(SAY[step]);
    await app.waitFor(words);
    expect(app.shows(APPROVE)).toBe(false);
    expect(app.shows(CLOSE)).toBe(true);
  });
}

for (const show of ["show-device", "show-operation"] as const) {
  test(`a computer that is away cannot be answered, and its request is not over (${show})`, async () => {
    const { app, calls } = await openCard(show);
    await app.keyboard.press(SAY.disconnected);
    await app.waitFor(HELD);
    await app.press(APPROVE).catch(() => undefined);
    expect(calls).toEqual([]);
    expect(app.shows(CLOSE)).toBe(false);

    await app.keyboard.press(SAY.connected);
    await app.waitUntil(() => !app.shows(HELD));
    await app.keyboard.press(SAY.gone);
    await app.waitFor(CLOSE);
    // What it said last stays when it goes away again.
    await app.keyboard.press(SAY.disconnected);
    expect(app.shows(HELD)).toBe(false);
    expect(app.shows(CLOSE)).toBe(true);
  });
}

test("an operation shows who asks what, and an answer that may be lost is not sent again", async () => {
  const { app, calls } = await openCard("show-operation");
  expect(app.shows("Restart Computer service")).toBe(true);
  expect(app.shows("Mini")).toBe(true);
  await app.press(APPROVE);
  await app.waitFor("id:request-card-problem");
  expect(calls).toEqual([["mini", "op", "approve"]]);
  expect(app.shows(APPROVE)).toBe(true);
});

import { expect, open, test } from "nsh/test";

test("a load shows its shape after 300ms, and after 10 seconds it says so and offers a way out", async () => {
  const app = await open("./DeskStateEmptyWork.fixture.tsx", { platform: "macos", clock: {} });
  const long = "id:desk-state-loading-long";
  const shape = () => app.shows("id:desk-state-loading-pane");

  expect(shape()).toBe(false);
  await app.wait(350);
  expect(shape()).toBe(true);
  expect(app.shows(long)).toBe(false);

  await app.wait(10_000);
  expect(app.shows("Your terminals take longer than usual")).toBe(true);

  // Trying again starts the wait from the beginning.
  await app.press("id:empty-work-try-again");
  expect(app.shows(long)).toBe(false);
  await app.wait(9_000);
  expect(app.shows(long)).toBe(false);
  await app.wait(1_100);
  expect(app.shows(long)).toBe(true);
});

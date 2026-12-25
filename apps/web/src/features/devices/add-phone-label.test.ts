import { createAddPhoneAttemptStore, type AddPhonePort } from "@sigo/access/headless";
import { expect, test } from "vitest";

const environmentId = "0b9f6c1e-3f0a-4a53-9d3c-6a4b2f1d7e10";
const token = "t".repeat(43);

async function labelFor(name: string) {
  const port: AddPhonePort = {
    issueCode: () =>
      Promise.resolve({
        code: token,
        expiresAt: Date.now() + 60_000,
        environmentId,
        fingerprint: token,
        environmentName: "Default",
      }),
    cancelCode: () => Promise.resolve(),
    codeStatus: () => Promise.resolve({ state: "waiting", expiresAt: 0 }),
    issueLogin: () =>
      Promise.resolve({
        service: "https://sigo.test",
        account: "Ada",
        token,
        expiresAt: Date.now() + 60_000,
      }),
    cancelLogin: () => Promise.resolve(),
    computers: () => Promise.resolve([{ id: environmentId, name }]),
  };
  const store = createAddPhoneAttemptStore();
  await store.getState().start(port);
  const { attempt } = store.getState();
  if (attempt.kind !== "active") throw new Error(`Expected a QR code, got ${attempt.kind}.`);
  return decodeURIComponent(attempt.link.replaceAll("+", " "));
}

test("the QR code takes any computer name without half of an emoji", async () => {
  expect(await labelFor("Studio 2")).toContain("Studio 2");
  // 64 emoji are a valid name, and 128 UTF-16 units; one unit before them moves the cut into an emoji.
  const link = await labelFor(`a${"\u{1f600}".repeat(63)}`);
  expect(link).toContain(`a${"\u{1f600}".repeat(31)}`);
  expect(link).not.toContain("\u{1f600}".repeat(32));
  // A family emoji is joined by invisible characters, which the code refuses.
  expect(await labelFor("\u{1f468}\u200d\u{1f469} Mac")).toContain("\u{1f468}\u{1f469} Mac");
});

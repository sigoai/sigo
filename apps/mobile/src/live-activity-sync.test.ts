import { expect, test, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: vi.fn() } }));
vi.mock("./account/account-client.ts", () => ({ readBearer: vi.fn() }));
vi.mock("./live-activity-key.ts", () => ({ liveActivityKey: vi.fn(), native: vi.fn() }));
vi.mock("./push-credential.ts", () => ({ registerLiveActivityWithGateway: vi.fn() }));

const { endedOnGateway } = await import("./live-activity.ts");

// On foregrounding, decide from the registration response whether to end local Live Activities: end only when the gateway explicitly says none are active.
test("网关回 active: false 时结束本地实时活动", async () => {
  expect(await endedOnGateway(Response.json({ registered: true, active: false }))).toBe(true);
});

test("网关说还在、旧版服务不回 active、回应不认得或请求失败时不动本地实时活动", async () => {
  expect(await endedOnGateway(Response.json({ registered: true, active: true }))).toBe(false);
  expect(await endedOnGateway(Response.json({ registered: true }))).toBe(false);
  expect(await endedOnGateway(Response.json({ revoked: true }))).toBe(false);
  expect(await endedOnGateway(new Response("not json"))).toBe(false);
  expect(
    await endedOnGateway(Response.json({ registered: true, active: false }, { status: 500 })),
  ).toBe(false);
});

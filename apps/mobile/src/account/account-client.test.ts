import { AccountApi } from "@sigo/accounts/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const OFFICIAL = new URL("https://api.sigo.test");
const OTHER = new URL("https://evil.example");
const OFFICIAL_TOKEN = "official-token.signature";

const device = vi.hoisted(() => ({
  secure: new Map<string, string>(),
  openAuthSession: vi.fn(),
}));

vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
  Platform: { OS: "ios" },
}));
vi.mock("expo-constants", () => ({ default: {} }));
vi.mock("expo-linking", () => ({
  createURL: (path: string) => `sigo://${path.replace(/^\//, "")}`,
}));
vi.mock("expo-network", () => ({ addNetworkStateListener: () => ({ remove: () => undefined }) }));
vi.mock("expo-web-browser", () => ({ openAuthSessionAsync: device.openAuthSession }));
vi.mock("expo-apple-authentication", () => ({
  AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
  signInAsync: async () => ({
    identityToken: "identity",
    authorizationCode: "code",
    fullName: null,
  }),
}));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async () => "digest",
  getRandomBytesAsync: async () => new Uint8Array(32),
  randomUUID: () => crypto.randomUUID(),
}));
vi.mock("expo-secure-store", () => ({
  getItem: (key: string) => device.secure.get(key) ?? null,
  getItemAsync: async (key: string) => device.secure.get(key) ?? null,
  setItem: (key: string, value: string) => void device.secure.set(key, value),
  setItemAsync: async (key: string, value: string) => void device.secure.set(key, value),
}));
vi.mock("./service-choice.ts", () => ({
  officialService: new URL("https://api.sigo.test"),
  isOfficial: (service: URL) => service.origin === "https://api.sigo.test",
}));

import { AccountExists, readBearer, readStoredBearer, signIn, signOut } from "./account-client.ts";
import { signInWithLark } from "./lark-login.ts";

/** Every request that left the phone: its URL and all header values. */
let requests: { url: string; headers: string }[];
/** What the Service answers to the native sheet of Apple. */
let appleAnswer: unknown;

beforeEach(() => {
  device.secure.clear();
  requests = [];
  appleAnswer = undefined;
  // The system browser comes back with a session that the official Service issued.
  device.openAuthSession.mockReset().mockResolvedValue({
    type: "success",
    url: `sigo://auth?${new URLSearchParams({
      cookie: `__Secure-better-auth.session_token=${OFFICIAL_TOKEN}; Max-Age=604800; Path=/; HttpOnly; Secure`,
    })}`,
  });
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push({ url: request.url, headers: JSON.stringify([...request.headers]) });
    if (appleAnswer && request.url.endsWith("/apple/native-sign-in"))
      return Response.json(appleAnswer, { status: 409 });
    return request.url.endsWith("/sign-in/social")
      ? Response.json({ url: "https://github.com/login/oauth/authorize", redirect: true })
      : Response.json(null);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function storedCookie(token: string) {
  return JSON.stringify({ "__Secure-better-auth.session_token": { value: token, expires: null } });
}

function sentTo(service: URL, token: string) {
  return requests.filter(
    ({ url, headers }) => new URL(url).origin === service.origin && headers.includes(token),
  );
}

async function useSession(service: URL) {
  await new AccountApi(service, { bearer: () => readBearer(service) }).readSession();
  await signOut(service);
}

test("a Lark browser return must match the attempt before the phone accepts a new session", async () => {
  await signIn(OFFICIAL, "github");
  const attempt = crypto.randomUUID();
  const claim = vi.fn();
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url.endsWith("/login"))
      return Response.json({
        attempt,
        launch: OFFICIAL.origin + "/v1/lark/authorize",
        name: "Payments",
      });
    if (request.url.endsWith("/decision")) {
      claim(await request.json());
      return Response.json({ handoff: "one-time", workspace: "payments" });
    }
    if (request.url.endsWith("/verify"))
      return Response.json(
        {},
        {
          headers: {
            "Set-Cookie": "better-auth.session_token=second.signature; Path=/; HttpOnly; Secure",
          },
        },
      );
    return Response.json({
      user: { id: "other", name: "Ada", email: "" },
      session: { expiresAt: "2030-01-01" },
    });
  });
  device.openAuthSession.mockResolvedValueOnce({
    type: "success",
    url: "sigo://lark?attempt=" + crypto.randomUUID(),
  });
  await expect(signInWithLark(OFFICIAL, { address: "acme" })).rejects.toThrow(
    "Invalid sign-in return.",
  );
  expect(claim).not.toHaveBeenCalled();
  device.openAuthSession.mockResolvedValueOnce({ type: "cancel" });
  await expect(signInWithLark(OFFICIAL, { address: "acme" })).resolves.toBeUndefined();
  device.openAuthSession.mockResolvedValueOnce({
    type: "success",
    url: "sigo://lark?attempt=" + attempt,
  });
  const next = await signInWithLark(OFFICIAL, { address: "acme" });
  expect(next?.id).toBe("other");
  expect(next?.session.bearer).toBe("second.signature");
  expect(readStoredBearer(OFFICIAL)).toBe(OFFICIAL_TOKEN);
  expect(claim).toHaveBeenCalledWith({ attempt, mobile: "A".repeat(43) });
});

test("a session another Service issued through the browser is never used for the configured Service", async () => {
  await signIn(OTHER, "github").catch(() => false);
  await useSession(OTHER);

  expect(sentTo(OTHER, OFFICIAL_TOKEN)).toEqual([]);
  expect([...device.secure.values()].join()).not.toContain(OFFICIAL_TOKEN);
  expect(device.openAuthSession).not.toHaveBeenCalled();
});

test("browser sign-in to the official Service keeps and uses its session", async () => {
  await expect(signIn(OFFICIAL, "github")).resolves.toBe(true);
  expect(readStoredBearer(OFFICIAL)).toBe(OFFICIAL_TOKEN);
  await useSession(OFFICIAL);
  expect(sentTo(OFFICIAL, OFFICIAL_TOKEN)).not.toEqual([]);
  await expect(readBearer(OFFICIAL)).resolves.toBeUndefined();
});

test("Apple names the way in when its email belongs to another account", async () => {
  const conflict = { provider: "apple", methods: ["google"] };
  appleAnswer = { code: "account_exists", ...conflict };
  const refused = signIn(OFFICIAL, "apple");
  await expect(refused).rejects.toBeInstanceOf(AccountExists);
  await expect(refused).rejects.toMatchObject({ conflict });
  await expect(readBearer(OFFICIAL)).resolves.toBeUndefined();
});

test("a stored session is not sent when its recorded issuer is a different Service", async () => {
  device.secure.set("sigo_cookie", storedCookie("staging-token"));
  device.secure.set("sigo_issuer", "https://api.staging.example");

  expect(readStoredBearer(OFFICIAL)).toBeUndefined();
  await useSession(OFFICIAL);
  expect(sentTo(OFFICIAL, "staging-token")).toEqual([]);

  await expect(signIn(OFFICIAL, "github")).resolves.toBe(true);
  expect(readStoredBearer(OFFICIAL)).toBe(OFFICIAL_TOKEN);
});

test.each([
  [OFFICIAL, "sigo"],
  [OTHER, "sigo_https_evil.example"],
])("a session stored before issuers were recorded stays signed in: %s", async (service, prefix) => {
  device.secure.set(`${prefix}_cookie`, storedCookie("existing-token"));

  expect(readStoredBearer(service)).toBe("existing-token");
  await expect(readBearer(service)).resolves.toBe("existing-token");
  expect(device.secure.get(`${prefix}_issuer`)).toBe(service.origin);
});

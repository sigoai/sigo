import { readAddDeviceLink } from "@sigo/access/contract";
import { describe, expect, test } from "vitest";

// Scanned QR codes and system-camera deep links: accept only `sigo://add?...` and do not open the confirmation sheet when fields are invalid.

const TOKEN = "A".repeat(43);
const ENVIRONMENT = "3f1c9a2e-6b7d-4e5f-8a9b-0c1d2e3f4a5b";

function link(overrides: Record<string, string> = {}) {
  const params = new URLSearchParams({
    s: "https://sigo.example",
    e: ENVIRONMENT,
    k: TOKEN,
    t: TOKEN,
    l: TOKEN,
    a: "alex-chen",
    p: "github",
    c: "MacBook Pro",
    n: "3",
    ...overrides,
  });
  return `sigo://add?${params.toString()}`;
}

describe("添加设备二维码", () => {
  test("读出服务、电脑、ticket、登录凭据和确认页要显示的账号信息", () => {
    expect(readAddDeviceLink(link())).toEqual({
      service: "https://sigo.example",
      environmentId: ENVIRONMENT,
      fingerprint: TOKEN,
      code: TOKEN,
      login: TOKEN,
      account: "alex-chen",
      provider: "github",
      computer: "MacBook Pro",
      computers: 3,
    });
  });

  test("别的深链、明文 http 服务、缺 ticket 或电脑名带控制字符都不认", () => {
    expect(readAddDeviceLink(link().replace("sigo://add", "sigo://remote"))).toBeUndefined();
    expect(readAddDeviceLink(link({ s: "http://sigo.example" }))).toBeUndefined();
    expect(readAddDeviceLink(link({ t: "short" }))).toBeUndefined();
    expect(readAddDeviceLink(link({ c: "Mac‮book" }))).toBeUndefined();
    expect(readAddDeviceLink("https://sigo.example/add")).toBeUndefined();
  });
});

test("accepts the independently decoded Desktop pairing fixture", () => {
  const fingerprint = "b".repeat(43);
  const ticket = "a".repeat(43);
  const login = "c".repeat(43);
  const environmentId = "01234567-89ab-cdef-0123-456789abcdef";
  const payload =
    `sigo://add?s=https%3A%2F%2Fpair.example.com&e=${environmentId}&k=${fingerprint}&t=${ticket}&l=${login}` +
    "&a=A+%26+B&c=%E5%B0%8F%E6%98%8E+%2B+Mac&p=github";

  expect(readAddDeviceLink(payload)).toEqual({
    service: "https://pair.example.com",
    environmentId,
    fingerprint,
    code: ticket,
    login,
    account: "A & B",
    computer: "\u5c0f\u660e + Mac",
    provider: "github",
  });
});

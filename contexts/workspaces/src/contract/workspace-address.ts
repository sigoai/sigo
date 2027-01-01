import { z } from "zod";

const reserved = new Set([
  "admin",
  "api",
  "app",
  "auth",
  "billing",
  "dashboard",
  "desktop",
  "device",
  "help",
  "home",
  "join",
  "lark",
  "login",
  "logout",
  "mobile",
  "new",
  "oauth",
  "relay",
  "root",
  "settings",
  "sigo",
  "signin",
  "signup",
  "support",
  "system",
  "v1",
  "web",
  "workspace",
  "workspaces",
  "www",
]);

export const workspaceAddressSchema: z.ZodString = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(63)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .refine((address) => !reserved.has(address));

/**
 * The address a Workspace name leads to: `Payments Team` is `payments-team`. People know the name and
 * never the address, so connecting Lark and the sign-in page both go through here. Undefined for a name
 * with letters outside the Latin alphabet: dropping them would lead to another Workspace.
 */
export function workspaceAddressFrom(name: string): string | undefined {
  const plain = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  if (/[^\P{L}a-z]/u.test(plain)) return undefined;
  const words = plain.replace(/['\u2019]/g, "").replace(/[^a-z0-9]+/g, "-");
  return workspaceAddressSchema.safeParse(words.replace(/^-|-$/g, "")).data;
}

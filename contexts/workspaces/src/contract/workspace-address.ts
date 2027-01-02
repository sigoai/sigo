import { z } from "zod";

const reserved = new Set([
  "about",
  "admin",
  "api",
  "app",
  "auth",
  "billing",
  "blog",
  "cli",
  "computers",
  "dashboard",
  "desktop",
  "device",
  "docs",
  "explainers",
  "gallery",
  "help",
  "home",
  "join",
  "lark",
  "legal",
  "login",
  "logout",
  "mobile",
  "new",
  "news",
  "oauth",
  "pricing",
  "privacy",
  "relay",
  "root",
  "settings",
  "sigo",
  "signin",
  "signup",
  "status",
  "support",
  "system",
  "terminal-engine",
  "terms",
  "v1",
  "web",
  "workspace",
  "workspaces",
  "www",
]);

export const workspaceAddressValueSchema: z.ZodString = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(63)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

// Existing claims stay readable if a new page reserves their spelling.
export const workspaceAddressSchema: z.ZodString = workspaceAddressValueSchema.refine(
  (address) => !reserved.has(address),
);

/** The name suggests the address. A non-Latin name uses the Workspace key instead. */
export function workspaceAddressFrom(name: string, key?: string): string | undefined {
  const plain = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  const words = plain.replace(/['\u2019]/g, "").replace(/[^a-z0-9]+/g, "-");
  const slug = words.replace(/^-|-$/g, "").slice(0, 63).replace(/-$/, "");
  const candidate = /[^\P{L}a-z]/u.test(plain) || slug.length < 2 ? key?.toLowerCase() : slug;
  if (candidate && key && reserved.has(candidate)) return candidate + "-2";
  return workspaceAddressSchema.safeParse(candidate).data;
}

export const workspaceAddressSuggestionSchema: z.ZodObject<{ suggestion: z.ZodString }> = z.object({
  suggestion: workspaceAddressSchema,
});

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

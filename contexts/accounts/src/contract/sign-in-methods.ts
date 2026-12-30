import { z } from "zod";

import { accountProviderSchema } from "./service-metadata.ts";

export const SIGN_IN_METHODS_PATH = "/v1/account/sign-in-methods";
const target: z.ZodObject<{ id: z.ZodString; name: z.ZodString }> = z.object({
  id: z.string().min(1),
  name: z.string(),
});
const method: z.ZodObject<{
  id: z.ZodString;
  provider: z.ZodEnum<{ github: "github"; google: "google"; apple: "apple"; lark: "lark" }>;
  company: z.ZodOptional<z.ZodString>;
  impacts: z.ZodArray<typeof target>;
}> = z.object({
  id: z.string(),
  provider: z.enum(["github", "google", "apple", "lark"]),
  company: z.string().optional(),
  impacts: z.array(target),
});
const ending: z.ZodObject<{ name: z.ZodString; removeAt: z.ZodNumber }> = z.object({
  name: z.string(),
  removeAt: z.int(),
});
export const signInMethodsSchema: z.ZodObject<{
  methods: z.ZodArray<typeof method>;
  available: z.ZodArray<typeof accountProviderSchema>;
  lark: z.ZodArray<typeof target>;
  fresh: z.ZodBoolean;
  ending: z.ZodOptional<z.ZodArray<typeof ending>>;
  larkAddress: z.ZodOptional<z.ZodBoolean>;
}> = z.object({
  methods: z.array(method),
  available: z.array(accountProviderSchema),
  lark: z.array(target),
  fresh: z.boolean(),
  ending: z.array(ending).optional(),
  larkAddress: z.boolean().optional(),
});
export type SignInMethodsList = z.infer<typeof signInMethodsSchema>;
export const removeMethodSchema: z.ZodObject<{
  id: z.ZodString;
  impacts: z.ZodArray<z.ZodString>;
}> = z.strictObject({ id: z.string().min(1), impacts: z.array(z.string().min(1)) });

export const methodLaunchSchema: z.ZodObject<{ launch: z.ZodURL }> = z.object({ launch: z.url() });
export const addMethodSchema: z.ZodObject<{
  provider: typeof accountProviderSchema;
  mobile: z.ZodOptional<z.ZodLiteral<true>>;
}> = z.strictObject({ provider: accountProviderSchema, mobile: z.literal(true).optional() });

import {
  accessPolicySchema,
  pendingApprovalSchema,
  revokedDeviceSchema,
  trustedDeviceSchema,
} from "@sigo/access/contract";
import { coreReportSchema } from "@sigo/environment/contract";
import { z } from "zod";

import {
  accountSchema,
  apiProcedureSchema,
  cliErrorSchema,
  computerSchema,
  doctorCheckSchema,
  envelope,
  hostStatusFields,
} from "./contract-shared.ts";

export const errorOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("error"),
  error: cliErrorSchema,
});

export const helpOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("help"),
  text: z.string(),
});

export const completionOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("completion"),
  shell: z.enum(["bash", "zsh", "fish"]),
  script: z.string(),
});

export const statusOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("status"),
  ...hostStatusFields,
});

export const doctorOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("doctor"),
  checks: z.array(doctorCheckSchema),
});

export const overviewOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("overview"),
  ...hostStatusFields,
  cacheAgeMs: z.number().int().nonnegative().nullable(),
  cacheUpdatedAt: z.iso.datetime().nullable().optional(),
  needsYou: z.array(z.string()).nullable().optional(),
});

export const loginOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("login"),
  account: accountSchema,
});

export const whoamiOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("whoami"),
  account: accountSchema,
  service: z.url(),
  source: z.enum(["stored", "environment"]),
});

export const logoutOutputSchema = z.strictObject({ ...envelope, type: z.literal("logout") });

export const computerLinkOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("computer_link"),
  account: accountSchema,
});

export const computerListOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("computer_list"),
  computers: z.array(computerSchema),
  quota: z.number().int().nonnegative(),
});

export const computerViewOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("computer_view"),
  computer: computerSchema,
});

export const computerConnectOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("computer_connect"),
  id: z.string(),
  version: z.string(),
  updateAvailable: z.boolean(),
});

export const computerUpdateOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("computer_update"),
  id: z.string(),
});

export const computerRenameOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("computer_rename"),
  id: z.string(),
  name: z.string(),
});

export const computerUnlinkOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("computer_unlink"),
  id: z.string(),
});

export const unlinkOutputSchema = z.strictObject({ ...envelope, type: z.literal("unlink") });

export const openOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("open"),
  url: z.url(),
});

export const webOpenOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("web_open"),
  url: z.url(),
});

export const devicesOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("devices"),
  policy: accessPolicySchema,
  devices: z.array(trustedDeviceSchema.omit({ online: true })),
  pending: z.array(pendingApprovalSchema),
  revoked: z.array(revokedDeviceSchema),
});

export const deviceActionOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("device_action"),
  action: z.enum(["approve", "confirm", "deny", "restore", "revoke"]),
  deviceId: z.string(),
});

export const devicePolicyOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("device_policy"),
  policy: accessPolicySchema,
});

export const daemonReadyOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("daemon_ready"),
  origin: z.url(),
  workbenchUrl: z.url(),
  core: coreReportSchema,
});

export const daemonServiceOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("daemon_service"),
  manager: z.enum(["launchd", "systemd"]),
  label: z.string(),
  installed: z.boolean(),
  state: z.enum(["not_installed", "stopped", "starting", "running", "stopping", "failed"]),
  pid: z.number().int().positive().nullable(),
});

export const daemonLogsOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("daemon_logs"),
  manager: z.enum(["launchd", "systemd"]),
  label: z.string(),
  text: z.string(),
});

export const versionOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("version"),
  version: z.string(),
  /** True only for a build that carries the release signing key. */
  signed: z.boolean(),
});

export const runtimeUpdateOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("runtime_update"),
  version: z.string(),
  changed: z.boolean(),
  active: z.boolean(),
  commandPath: z.string().optional(),
});

export const apiResultOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("api_result"),
  procedure: apiProcedureSchema,
  result: z.json(),
});

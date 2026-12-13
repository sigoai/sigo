import {
  accessPolicySchema,
  pendingApprovalSchema,
  revokedDeviceSchema,
  trustedDeviceSchema,
} from "@sigo/access/contract";
import { coreReportSchema, hostDaemonHolderSchema } from "@sigo/environment/contract";
import type { NativeApplicationProcedure } from "@sigo/host-daemon/protocol-client";
import {
  replicaTaskListRowSchema,
  workspaceReplicaAge,
} from "@sigo/host-daemon/workspace-replica-contract";
import {
  taskCommentSchema,
  taskRowSchema,
  taskStatusRowSchema,
  taskViewProjectContextFields,
} from "@sigo/tasks/contract";
import {
  workspaceDocumentListItemSchema,
  workspaceDocumentSchema,
  canonicalWorkspaceProjectSchema,
  projectProgressSchema,
  workspaceSchema,
} from "@sigo/workspaces/contract";
import { z } from "zod";

import { agentRowSchema } from "./agent-output.ts";
import { spaceRowSchema, terminalRowSchema } from "./workbench-output.ts";

export const apiProcedureSchema = z.enum({
  status: "status",
  diagnostics: "diagnostics",
  ownerWorkbench: "ownerWorkbench",
  ownerDevice: "ownerDevice",
  remoteComputer: "remoteComputer",
  agentCommand: "agentCommand",
  terminalWrite: "terminalWrite",
} satisfies { [Procedure in NativeApplicationProcedure]: Procedure });

const account = z.strictObject({ id: z.string(), name: z.string(), email: z.string() });

const envelope = { schemaVersion: z.literal(1) };
const status = {
  holder: hostDaemonHolderSchema.nullable(),
  link: z.enum(["not_linked", "linked", "unlinked", "unknown"]),
  service: z.url().nullable(),
  trustedDevices: z.number().int().nonnegative(),
};

const doctorCheck = {
  id: z.enum([
    "daemon_registration",
    "daemon",
    "core",
    "relay",
    "account",
    "link",
    "permissions",
    "version",
    "linger",
    "runtime",
    "startup",
  ]),
  code: z.string(),
  message: z.string(),
};
const doctorCheckSchema = z.discriminatedUnion("status", [
  z.strictObject({ ...doctorCheck, status: z.literal("pass") }),
  z.strictObject({ ...doctorCheck, status: z.literal("fail"), next: z.string() }),
  z.strictObject({ ...doctorCheck, status: z.literal("skip"), next: z.string() }),
]);
export type DoctorCheck = z.infer<typeof doctorCheckSchema>;

const computer = z.strictObject({
  id: z.string(),
  name: z.string(),
  local: z.boolean(),
  online: z.boolean(),
  latencyMs: z.number().int().nonnegative().nullable(),
  linkedAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime().nullable(),
});

const cliErrorSchema = z.strictObject({
  code: z.enum([
    "failed",
    "usage",
    "sign_in_required",
    "account_mismatch",
    "computer_offline",
    "approval_required",
    "remote_write_disabled",
    "document_conflict",
    "wait_timeout",
    "cloud_wake_failed",
  ]),
  message: z.string(),
  next: z.string(),
  requestId: z.string().optional(),
});

const workbenchIssue = z.strictObject({
  computerId: z.string().nullable(),
  computerName: z.string().nullable(),
  targetId: z.string().nullable(),
  error: cliErrorSchema,
});

const agentListFields = { agents: z.array(agentRowSchema), issues: z.array(workbenchIssue) };

export const cliOutputSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...envelope,
    type: z.literal("error"),
    error: cliErrorSchema,
  }),
  z.strictObject({ ...envelope, type: z.literal("help"), text: z.string() }),
  z.strictObject({
    ...envelope,
    type: z.literal("completion"),
    shell: z.enum(["bash", "zsh", "fish"]),
    script: z.string(),
  }),
  z.strictObject({ ...envelope, type: z.literal("status"), ...status }),
  z.strictObject({
    ...envelope,
    type: z.literal("doctor"),
    checks: z.array(doctorCheckSchema),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("overview"),
    ...status,
    cacheAgeMs: z.number().int().nonnegative().nullable(),
    cacheUpdatedAt: z.iso.datetime().nullable().optional(),
    needsYou: z.array(z.string()).nullable().optional(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("login"),
    account,
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("whoami"),
    account,
    service: z.url(),
    source: z.enum(["stored", "environment"]),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("workspace_list"),
    workspaces: z.array(workspaceSchema),
    defaultId: z.string().nullable(),
    cache: workspaceReplicaAge.nullable(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("workspace_view"),
    workspace: workspaceSchema,
    cache: workspaceReplicaAge.nullable(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("workspace_use"),
    workspace: workspaceSchema,
    cache: workspaceReplicaAge.nullable(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("task_list"),
    workspace: workspaceSchema,
    tasks: z.array(replicaTaskListRowSchema),
    statuses: z.array(taskStatusRowSchema),
    cache: workspaceReplicaAge.nullable(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("task_view"),
    workspace: workspaceSchema,
    task: taskRowSchema,
    status: taskStatusRowSchema.nullable(),
    comments: z.array(taskCommentSchema).optional(),
    ...taskViewProjectContextFields,
    cache: workspaceReplicaAge.nullable(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("task_write"),
    operation: z.enum(["create", "edit", "close", "comment"]),
    id: z.string(),
    mutationId: z.uuid(),
    queued: z.boolean(),
    task: taskRowSchema.optional(),
    comment: taskCommentSchema.optional(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("document_list"),
    workspace: workspaceSchema,
    documents: z.array(workspaceDocumentListItemSchema),
    cache: workspaceReplicaAge.nullable(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("document_view"),
    workspace: workspaceSchema,
    document: workspaceDocumentSchema,
    cache: workspaceReplicaAge.nullable(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("document_create"),
    id: z.uuid(),
    mutationId: z.uuid(),
    queued: z.boolean(),
    document: workspaceDocumentSchema.optional(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("document_edit"),
    id: z.uuid(),
    markdown: z.string(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("project_list"),
    workspace: workspaceSchema,
    projects: z.array(canonicalWorkspaceProjectSchema),
    cache: workspaceReplicaAge.nullable(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("project_view"),
    workspace: workspaceSchema,
    project: canonicalWorkspaceProjectSchema,
    progress: projectProgressSchema.optional(),
    cache: workspaceReplicaAge.nullable(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("project_write"),
    operation: z.enum(["create", "edit", "delete", "restore"]),
    id: z.uuid(),
    mutationId: z.uuid(),
    queued: z.boolean(),
    project: canonicalWorkspaceProjectSchema.optional(),
  }),
  z.strictObject({ ...envelope, type: z.literal("logout") }),
  z.strictObject({ ...envelope, type: z.literal("computer_link"), account }),
  z.strictObject({
    ...envelope,
    type: z.literal("computer_list"),
    computers: z.array(computer),
    quota: z.number().int().nonnegative(),
  }),
  z.strictObject({ ...envelope, type: z.literal("computer_view"), computer }),
  z.strictObject({
    ...envelope,
    type: z.literal("computer_connect"),
    id: z.string(),
    version: z.string(),
    updateAvailable: z.boolean(),
  }),
  z.strictObject({ ...envelope, type: z.literal("computer_update"), id: z.string() }),
  z.strictObject({
    ...envelope,
    type: z.literal("computer_rename"),
    id: z.string(),
    name: z.string(),
  }),
  z.strictObject({ ...envelope, type: z.literal("computer_unlink"), id: z.string() }),
  z.strictObject({ ...envelope, type: z.literal("unlink") }),
  z.strictObject({
    ...envelope,
    type: z.literal("terminal_list"),
    terminals: z.array(terminalRowSchema),
    issues: z.array(workbenchIssue),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("terminal_view"),
    terminal: terminalRowSchema,
    text: z.string(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("terminal_send"),
    terminal: terminalRowSchema,
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("terminal_exec"),
    terminal: terminalRowSchema,
    stdout: z.string(),
    stderr: z.string(),
    exitCode: z.number().int().min(0).max(255).nullable(),
    timedOut: z.boolean(),
    truncated: z.boolean(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("space_list"),
    spaces: z.array(spaceRowSchema),
    issues: z.array(workbenchIssue),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("space_open"),
    space: spaceRowSchema,
    url: z.url(),
  }),
  z.strictObject({ ...envelope, type: z.literal("open"), url: z.url() }),
  z.strictObject({
    ...envelope,
    type: z.literal("devices"),
    policy: accessPolicySchema,
    devices: z.array(trustedDeviceSchema.omit({ online: true })),
    pending: z.array(pendingApprovalSchema),
    revoked: z.array(revokedDeviceSchema),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("device_action"),
    action: z.enum(["approve", "confirm", "deny", "restore", "revoke"]),
    deviceId: z.string(),
  }),
  z.strictObject({ ...envelope, type: z.literal("device_policy"), policy: accessPolicySchema }),
  z.strictObject({
    ...envelope,
    type: z.literal("daemon_ready"),
    origin: z.url(),
    workbenchUrl: z.url(),
    core: coreReportSchema,
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("daemon_service"),
    manager: z.enum(["launchd", "systemd"]),
    label: z.string(),
    installed: z.boolean(),
    state: z.enum(["not_installed", "stopped", "starting", "running", "stopping", "failed"]),
    pid: z.number().int().positive().nullable(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("daemon_logs"),
    manager: z.enum(["launchd", "systemd"]),
    label: z.string(),
    text: z.string(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("version"),
    version: z.string(),
    /** True only for a build that carries the release signing key. */
    signed: z.boolean(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("runtime_update"),
    version: z.string(),
    changed: z.boolean(),
    active: z.boolean(),
    commandPath: z.string().optional(),
  }),
  z.strictObject({ ...envelope, type: z.literal("chat_output"), text: z.string() }),
  z.strictObject({ ...envelope, type: z.literal("chat_exit"), status: z.number().int() }),
  z.strictObject({ ...envelope, type: z.literal("inbox"), ...agentListFields }),
  z.strictObject({ ...envelope, type: z.literal("agent_list"), ...agentListFields }),
  z.strictObject({ ...envelope, type: z.literal("agent_view"), agent: agentRowSchema }),
  z.strictObject({ ...envelope, type: z.literal("agent_reply"), selector: z.string() }),
  z.strictObject({ ...envelope, type: z.literal("agent_stop"), selector: z.string() }),
  z.strictObject({
    ...envelope,
    type: z.literal("agent_state"),
    selector: z.string(),
    state: agentRowSchema.shape.state,
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("agent_wait"),
    selector: z.string(),
    state: z.literal("Done"),
    until: z.literal("done"),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("terminal_attach_data"),
    encoding: z.literal("base64"),
    data: z.base64(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("terminal_attach_status"),
    state: z.enum([
      "waking",
      "waiting_for_terminal",
      "observing",
      "controlling",
      "reconnecting",
      "approval_required",
      "notice",
    ]),
    message: z.string().optional(),
    requestId: z.string().optional(),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("api_result"),
    procedure: apiProcedureSchema,
    result: z.json(),
  }),
  z.strictObject({ ...envelope, type: z.literal("web_open"), url: z.url() }),
]);
export type CliOutput = z.infer<typeof cliOutputSchema>;
type WithoutVersion<T> = T extends unknown ? Omit<T, "schemaVersion"> : never;
export type CliResult = WithoutVersion<Exclude<CliOutput, { type: "error" }>>;
export type CliError = Extract<CliOutput, { type: "error" }>["error"];

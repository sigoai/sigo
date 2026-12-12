import {
  checkConditionsResponseSchema,
  claimProposalWebhookUrlResponseSchema,
  createRoutineResponseSchema,
  deleteRoutineResponseSchema,
  getRoutineResponseSchema,
  ingestSealedWebhookResponseSchema,
  listRoutinesResponseSchema,
  ROUTINE_API_PATHS,
  runRoutineNowResponseSchema,
  setBotRoutineMuteResponseSchema,
  toggleRoutineResponseSchema,
  updateRoutineResponseSchema,
  type CheckConditionsRequest,
  type CheckConditionsResponse,
  type ClaimProposalWebhookUrlRequest,
  type ClaimProposalWebhookUrlResponse,
  type CreateRoutineRequest,
  type CreateRoutineResponse,
  type DeleteRoutineRequest,
  type DeleteRoutineResponse,
  type GetRoutineRequest,
  type GetRoutineResponse,
  type IngestSealedWebhookRequest,
  type IngestSealedWebhookResponse,
  type ListRoutinesRequest,
  type ListRoutinesResponse,
  type RunRoutineNowRequest,
  type RunRoutineNowResponse,
  type SetBotRoutineMuteRequest,
  type SetBotRoutineMuteResponse,
  type ToggleRoutineRequest,
  type ToggleRoutineResponse,
  type UpdateRoutineRequest,
  type UpdateRoutineResponse,
} from "./contract.ts";

export { ROUTINES_NAMESPACE, ROUTINES_TABLE_PREFIX } from "./contract.ts";

/** Transport abstraction shared by Web, Desktop, Mobile, and Host daemon tests for Routine APIs. */
export interface RoutineApiTransport {
  postJson(path: string, body: unknown, signal?: AbortSignal): Promise<unknown>;
}

export async function listRoutines(
  transport: RoutineApiTransport,
  input: ListRoutinesRequest = {},
  signal?: AbortSignal,
): Promise<ListRoutinesResponse> {
  const raw = await transport.postJson(ROUTINE_API_PATHS.list, input, signal);
  return listRoutinesResponseSchema.parse(raw);
}

export async function getRoutine(
  transport: RoutineApiTransport,
  input: GetRoutineRequest,
  signal?: AbortSignal,
): Promise<GetRoutineResponse> {
  const raw = await transport.postJson(ROUTINE_API_PATHS.get, input, signal);
  return getRoutineResponseSchema.parse(raw);
}

export async function createRoutine(
  transport: RoutineApiTransport,
  input: CreateRoutineRequest,
  signal?: AbortSignal,
): Promise<CreateRoutineResponse> {
  const raw = await transport.postJson(ROUTINE_API_PATHS.create, input, signal);
  return createRoutineResponseSchema.parse(raw);
}

export async function updateRoutine(
  transport: RoutineApiTransport,
  input: UpdateRoutineRequest,
  signal?: AbortSignal,
): Promise<UpdateRoutineResponse> {
  const raw = await transport.postJson(ROUTINE_API_PATHS.update, input, signal);
  return updateRoutineResponseSchema.parse(raw);
}

export async function toggleRoutine(
  transport: RoutineApiTransport,
  input: ToggleRoutineRequest,
  signal?: AbortSignal,
): Promise<ToggleRoutineResponse> {
  const raw = await transport.postJson(ROUTINE_API_PATHS.toggle, input, signal);
  return toggleRoutineResponseSchema.parse(raw);
}

export async function deleteRoutine(
  transport: RoutineApiTransport,
  input: DeleteRoutineRequest,
  signal?: AbortSignal,
): Promise<DeleteRoutineResponse> {
  const raw = await transport.postJson(ROUTINE_API_PATHS.remove, input, signal);
  return deleteRoutineResponseSchema.parse(raw);
}

export async function runRoutineNow(
  transport: RoutineApiTransport,
  input: RunRoutineNowRequest,
  signal?: AbortSignal,
): Promise<RunRoutineNowResponse> {
  const raw = await transport.postJson(ROUTINE_API_PATHS.runNow, input, signal);
  return runRoutineNowResponseSchema.parse(raw);
}

export async function checkConditions(
  transport: RoutineApiTransport,
  input: CheckConditionsRequest = {},
  signal?: AbortSignal,
): Promise<CheckConditionsResponse> {
  const raw = await transport.postJson(ROUTINE_API_PATHS.checkConditions, input, signal);
  return checkConditionsResponseSchema.parse(raw);
}

export async function ingestSealedWebhook(
  transport: RoutineApiTransport,
  input: IngestSealedWebhookRequest,
  signal?: AbortSignal,
): Promise<IngestSealedWebhookResponse> {
  const raw = await transport.postJson(ROUTINE_API_PATHS.ingestWebhook, input, signal);
  return ingestSealedWebhookResponseSchema.parse(raw);
}

export async function setBotRoutineMute(
  transport: RoutineApiTransport,
  input: SetBotRoutineMuteRequest,
  signal?: AbortSignal,
): Promise<SetBotRoutineMuteResponse> {
  const raw = await transport.postJson(ROUTINE_API_PATHS.setMute, input, signal);
  return setBotRoutineMuteResponseSchema.parse(raw);
}

export async function claimProposalWebhookUrl(
  transport: RoutineApiTransport,
  input: ClaimProposalWebhookUrlRequest,
  signal?: AbortSignal,
): Promise<ClaimProposalWebhookUrlResponse> {
  const raw = await transport.postJson(ROUTINE_API_PATHS.claimProposalUrl, input, signal);
  return claimProposalWebhookUrlResponseSchema.parse(raw);
}

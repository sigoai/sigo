/** Minimal transport abstraction injected by Web, Desktop, or Mobile shells. */
export interface BotApiTransport {
  postJson(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  openStream(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Response>;
}

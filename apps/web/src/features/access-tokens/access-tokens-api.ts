import {
  ACCOUNT_AUTH_PATH,
  authErrorSchema,
  createdPersonalAccessTokenSchema,
  PERSONAL_ACCESS_TOKEN_LIMIT,
  PERSONAL_ACCESS_TOKEN_LIMIT_REACHED_CODE,
  PERSONAL_ACCESS_TOKEN_PATH,
  personalAccessTokenListSchema,
  type CreatedPersonalAccessToken,
  type CreatePersonalAccessToken,
  type PersonalAccessTokenSummary,
} from "@sigo/accounts/contract";

// Personal access token management (ADR-0050) against the Account Service. The caller injects the transport: the Web
// shell adds its Account Bearer itself, Desktop tunnels through the main-process proxy so the session never reaches
// the renderer. Responses are validated; the full token appears only in the `create` result and is never cached.

/** The account already has the most active tokens it can have; the create dialog keeps its input and says so. */
export class AccessTokenLimitReached extends Error {
  constructor() {
    super(`The account already has ${PERSONAL_ACCESS_TOKEN_LIMIT} active Personal access tokens.`);
    this.name = "AccessTokenLimitReached";
  }
}

/** The user declined the native Desktop confirmation prompt for Personal access token creation. */
export class AccessTokenCreationCancelled extends Error {
  constructor() {
    super("Personal access token creation was cancelled.");
    this.name = "AccessTokenCreationCancelled";
  }
}

/** Any other failed or malformed management request; `status` is the HTTP status, 0 for a malformed reply. */
export class AccessTokenRequestFailed extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Personal access token request failed (${status}).`);
    this.name = "AccessTokenRequestFailed";
    this.status = status;
  }
}

export interface AccessTokensApi {
  list(signal?: AbortSignal): Promise<readonly PersonalAccessTokenSummary[]>;
  create(input: CreatePersonalAccessToken): Promise<CreatedPersonalAccessToken>;
  revoke(id: string): Promise<void>;
}

export interface AccessTokensTransport {
  /** Account Service origin. */
  readonly origin: string;
  /** Authenticated fetch for the signed-in account. */
  readonly fetch: (request: Request) => Promise<Response>;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    // A non-JSON body is treated like a malformed reply by the schema checks below.
    return undefined;
  }
}

export function createAccessTokensApi({ origin, fetch }: AccessTokensTransport): AccessTokensApi {
  const url = (action: "list" | "create" | "revoke") =>
    new URL(`${ACCOUNT_AUTH_PATH}${PERSONAL_ACCESS_TOKEN_PATH}/${action}`, origin);
  const post = (action: "create" | "revoke", body: unknown) =>
    fetch(
      new Request(url(action), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  return {
    async list(signal) {
      const response = await fetch(new Request(url("list"), signal ? { signal } : {}));
      if (!response.ok) throw new AccessTokenRequestFailed(response.status);
      const parsed = personalAccessTokenListSchema.safeParse(await readJson(response));
      if (!parsed.success) throw new AccessTokenRequestFailed(0);
      return parsed.data.tokens;
    },
    async create(input) {
      const response = await post("create", input);
      const body = await readJson(response);
      if (!response.ok) {
        const error = authErrorSchema.safeParse(body);
        if (error.success && error.data.code === PERSONAL_ACCESS_TOKEN_LIMIT_REACHED_CODE)
          throw new AccessTokenLimitReached();
        throw new AccessTokenRequestFailed(response.status);
      }
      const parsed = createdPersonalAccessTokenSchema.safeParse(body);
      if (!parsed.success) throw new AccessTokenRequestFailed(0);
      return parsed.data;
    },
    async revoke(id) {
      const response = await post("revoke", { id });
      if (!response.ok) throw new AccessTokenRequestFailed(response.status);
    },
  };
}

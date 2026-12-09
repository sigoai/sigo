import { describe, expect, it } from "vitest";

import { createSpacesApi, spaceConflict, spaceErrorCode, spacesQueryKeys } from "./index.ts";

const ORIGIN = "https://service.test";
const SPACE = {
  id: "01930000-0000-7000-8000-000000000001",
  name: "Payments",
  key: "PAY",
  color: "tile-2",
  version: 1,
  role: "owner",
  memberCount: 1,
  createdAt: 1,
  updatedAt: 1,
};

function recordingFetch(response: () => Response) {
  const requests: Request[] = [];
  const fetch = (request: Request) => {
    requests.push(request);
    return Promise.resolve(response());
  };
  return { requests, fetch };
}

describe("createSpacesApi", () => {
  it("creates a Space with POST /v1/spaces on the Service origin", async () => {
    const { requests, fetch } = recordingFetch(() => Response.json(SPACE, { status: 201 }));
    const api = createSpacesApi({ origin: ORIGIN, fetch });
    const space = await api.client.create({ name: "Payments", key: "PAY", color: "tile-2" });
    expect(space).toEqual(SPACE);
    const [request] = requests;
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe(`${ORIGIN}/v1/spaces`);
    expect(await request?.json()).toEqual({ name: "Payments", key: "PAY", color: "tile-2" });
  });

  it("surfaces typed error codes", async () => {
    const { fetch } = recordingFetch(() =>
      Response.json(
        { defined: true, code: "SPACE_KEY_TAKEN", status: 409, message: "taken" },
        { status: 409 },
      ),
    );
    const api = createSpacesApi({ origin: ORIGIN, fetch });
    const error: unknown = await api.client
      .create({ name: "Payments", key: "PAY", color: "tile-2" })
      .catch((caught: unknown) => caught);
    expect(spaceErrorCode(error)).toBe("SPACE_KEY_TAKEN");
    expect(spaceErrorCode(new Error("offline"))).toBeUndefined();
  });

  it("updates a Space with PUT /v1/spaces/{id} and exposes the latest Space on a version conflict", async () => {
    const latest = { ...SPACE, name: "Billing", version: 3 };
    const { requests, fetch } = recordingFetch(() =>
      Response.json(
        { defined: true, code: "VERSION_CONFLICT", status: 409, message: "changed", data: latest },
        { status: 409 },
      ),
    );
    const api = createSpacesApi({ origin: ORIGIN, fetch });
    const input = { id: SPACE.id, name: "Pay", key: "PAY", color: "tile-2", version: 1 } as const;
    const error: unknown = await api.client.update(input).catch((caught: unknown) => caught);
    const [request] = requests;
    expect(request?.method).toBe("PUT");
    expect(request?.url).toBe(`${ORIGIN}/v1/spaces/${SPACE.id}`);
    expect(await request?.json()).toEqual({ name: "Pay", key: "PAY", color: "tile-2", version: 1 });
    expect(spaceErrorCode(error)).toBe("VERSION_CONFLICT");
    expect(spaceConflict(error)).toEqual(latest);
    expect(spaceConflict(new Error("offline"))).toBeUndefined();
  });

  it("rejects responses that do not match the contract", async () => {
    const { fetch } = recordingFetch(() => Response.json([{ ...SPACE, color: "#fff" }]));
    const api = createSpacesApi({ origin: ORIGIN, fetch });
    await expect(api.client.list()).rejects.toThrow(
      "Server response output does not match expected schema",
    );
  });

  it("scopes query keys under the Service origin", () => {
    expect(spacesQueryKeys.list(ORIGIN)).toEqual(["service", ORIGIN, "spaces", "list"]);
    const api = createSpacesApi({
      origin: ORIGIN,
      fetch: () => Promise.reject(new Error("unused")),
    });
    expect(
      api.utils.list.queryOptions({ queryKey: spacesQueryKeys.list(ORIGIN) }).queryKey,
    ).toEqual(["service", ORIGIN, "spaces", "list"]);
  });
});

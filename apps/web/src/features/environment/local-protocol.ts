import { EnvironmentHelloRefused, environmentProtocolSession } from "@sigo/environment/client";
import { environmentHello } from "@sigo/environment/contract";

import { version } from "../../../package.json";
import { pageOrigin } from "../account/page-location.ts";
import { LocalOwnerRequired } from "./channel-port.ts";
import { createProtoLocalProtocolExchange } from "./daemon-protocol.ts";

const localProtocol = environmentProtocolSession(
  environmentHello(import.meta.env.VITE_SIGO_RELEASE_SHA || version),
  createProtoLocalProtocolExchange(pageOrigin),
);

/** Negotiate the Local workbench daemon protocol once per session, mapping 403 to LocalOwnerRequired. */
export async function ensureLocalProtocolReady(signal?: AbortSignal): Promise<void> {
  try {
    await localProtocol.ready(signal);
  } catch (error) {
    if (error instanceof EnvironmentHelloRefused && error.status === 403)
      throw new LocalOwnerRequired();
    throw error;
  }
}

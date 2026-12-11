import { environmentProtocolSession, requestEnvironmentHello } from "@sigo/environment/client";
import { ENVIRONMENT_HELLO_PATH, environmentHello } from "@sigo/environment/contract";

import { version } from "../../../package.json";

export const webEnvironmentHello = environmentHello(
  import.meta.env.VITE_SIGO_RELEASE_SHA || version,
);

/** Browser windows share one session between their HTTP procedures and loopback data channels. */
export const localEnvironmentProtocol = environmentProtocolSession(
  webEnvironmentHello,
  (hello, signal) => requestEnvironmentHello(fetch, ENVIRONMENT_HELLO_PATH, hello, signal),
);

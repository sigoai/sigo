// Workbench API contract tests (SIGO-159): run the same cases (workbench-contract/cases.ts) across every transport and identity.
// To add a transport or identity: write a `WorkbenchTransport` adapter under workbench-contract/ and add it to the list below.
import { defineWorkbenchContract } from "./workbench-contract/cases.ts";
import { desktopProtocol } from "./workbench-contract/desktop.ts";
import { loopbackOwner } from "./workbench-contract/loopback.ts";
import { relayDevice } from "./workbench-contract/relay.ts";

for (const transport of [desktopProtocol, loopbackOwner, relayDevice])
  defineWorkbenchContract(transport);

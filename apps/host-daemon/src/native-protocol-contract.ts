import {
  eventIterator,
  oc,
  type ContractProcedure,
  type ErrorMap,
  type Meta,
} from "@orpc/contract";
import { ownerDeviceCommandSchema, ownerDeviceResultSchema } from "@sigo/access/contract";
import { environmentRpcContract } from "@sigo/environment/contract";

import { agentCallSchema, agentRecordSchema, type AgentRecord } from "./cli-agent-contract.ts";
import { cliWorkbenchOperationSchema, cliWorkbenchReplySchema } from "./cli-workbench-contract.ts";
import {
  remoteComputerCommandSchema,
  remoteComputerResultSchema,
} from "./remote-computer-contract.ts";

type NativeProtocolContract = typeof environmentRpcContract & {
  remoteComputer: ContractProcedure<
    typeof remoteComputerCommandSchema,
    typeof remoteComputerResultSchema,
    ErrorMap,
    Meta
  >;
  ownerWorkbench: ContractProcedure<
    typeof cliWorkbenchOperationSchema,
    typeof cliWorkbenchReplySchema,
    ErrorMap,
    Meta
  >;
  agentCommand: ContractProcedure<
    typeof agentCallSchema,
    ReturnType<typeof eventIterator<unknown, AgentRecord>>,
    ErrorMap,
    Meta
  >;
  ownerDevice: ContractProcedure<
    typeof ownerDeviceCommandSchema,
    typeof ownerDeviceResultSchema,
    ErrorMap,
    Meta
  >;
};

export const nativeProtocolContract: NativeProtocolContract = {
  ...environmentRpcContract,
  remoteComputer: oc
    .errors({})
    .input(remoteComputerCommandSchema)
    .output(remoteComputerResultSchema),
  ownerWorkbench: oc.errors({}).input(cliWorkbenchOperationSchema).output(cliWorkbenchReplySchema),
  agentCommand: oc.errors({}).input(agentCallSchema).output(eventIterator(agentRecordSchema)),
  ownerDevice: oc.errors({}).input(ownerDeviceCommandSchema).output(ownerDeviceResultSchema),
};

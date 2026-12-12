import { oc, type ContractProcedure, type ErrorMap, type Meta } from "@orpc/contract";
import { ownerDeviceCommandSchema, ownerDeviceResultSchema } from "@sigo/access/contract";
import { environmentRpcContract } from "@sigo/environment/contract";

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
  ownerDevice: oc.errors({}).input(ownerDeviceCommandSchema).output(ownerDeviceResultSchema),
};

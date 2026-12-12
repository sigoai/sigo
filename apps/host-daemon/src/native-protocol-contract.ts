import { oc, type ContractProcedure, type ErrorMap, type Meta } from "@orpc/contract";
import { ownerDeviceCommandSchema, ownerDeviceResultSchema } from "@sigo/access/contract";
import { environmentRpcContract } from "@sigo/environment/contract";

type NativeProtocolContract = typeof environmentRpcContract & {
  ownerDevice: ContractProcedure<
    typeof ownerDeviceCommandSchema,
    typeof ownerDeviceResultSchema,
    ErrorMap,
    Meta
  >;
};

export const nativeProtocolContract: NativeProtocolContract = {
  ...environmentRpcContract,
  ownerDevice: oc.errors({}).input(ownerDeviceCommandSchema).output(ownerDeviceResultSchema),
};

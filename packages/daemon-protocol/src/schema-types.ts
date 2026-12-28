import type { DescMessage, Message } from "@bufbuild/protobuf";

export type RpcMethodKind = "unary" | "server_streaming" | "client_streaming" | "bidi_streaming";

export type MessageInit<T extends Message> = {
  [K in Exclude<keyof T, "$typeName" | "$unknown">]?: T[K] extends Message | undefined
    ? MessageInit<NonNullable<T[K]>> | undefined
    : T[K] extends readonly (infer Item)[]
      ? readonly (Item extends Message ? MessageInit<Item> : Item)[]
      : OneofInit<T[K]>;
};

/** The chosen case of a oneof can hold a message. Any other field stays as it is. */
type OneofInit<T> = T extends { readonly case: infer Case; readonly value: infer Value }
  ? Value extends Message
    ? { readonly case: Case; readonly value: MessageInit<Value> }
    : T
  : T;

export interface ProtoMessageSchema<T extends Message = Message> {
  readonly desc: DescMessage;
  readonly _shape?: T;
}

export interface ProtoMethodSpec<
  I extends Message = Message,
  O extends Message = Message,
  K extends RpcMethodKind = RpcMethodKind,
> {
  readonly methodKind: K;
  readonly path: string;
  readonly input: ProtoMessageSchema<I>;
  readonly output: ProtoMessageSchema<O>;
}

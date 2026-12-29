// An instance property keeps admission off the Durable Object RPC surface. Hosts implement it
// for the lifetime of a whole call, including its asynchronous commit callbacks.
export interface AdmissionHost {
  admitWork<T>(run: () => Promise<T>, method: string): Promise<T>;
}
export function fenced<Host extends AdmissionHost, Args extends unknown[], Result>(
  method: (this: Host, ...args: Args) => Promise<Result>,
  context: ClassMethodDecoratorContext<Host, (this: Host, ...args: Args) => Promise<Result>>,
): (this: Host, ...args: Args) => Promise<Result> {
  return function (this: Host, ...args: Args): Promise<Result> {
    return this.admitWork(() => method.apply(this, args), String(context.name));
  };
}

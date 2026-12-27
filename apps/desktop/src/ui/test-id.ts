/** A test ID that has another name in the props of its parent, ready to spread by name. */
export const testIdOf = (testID: string | undefined): { readonly testID?: string } =>
  testID === undefined ? {} : { testID };

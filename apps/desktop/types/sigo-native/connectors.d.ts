/** The sign-ins of a computer for Settings > Connectors. Both answer with JSON. */
export interface SigoConnectorsModule {
  list(environmentId: string): Promise<string>;
  /** Ends a sign-in for every Bot. The answer says what is left to do at the service. */
  disconnect(environmentId: string, connectionId: string): Promise<string>;
}

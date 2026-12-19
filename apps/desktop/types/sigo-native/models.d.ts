export interface SigoModelsModule {
  getOverview(environmentId: string, botId: string): Promise<string>;
  detectCliAgents(environmentId: string): Promise<string>;
  updateSlots(
    environmentId: string,
    botId: string,
    brainJson: string,
    routineCheapJson: string,
  ): Promise<string>;
  connectCredential(
    environmentId: string,
    provider: string,
    apiKey: string,
    modelId: string,
    botId: string,
  ): Promise<string>;
  connectCustomEndpoint(
    environmentId: string,
    baseUrl: string,
    protocol: string,
    apiKey: string,
    modelId: string,
    botId: string,
  ): Promise<string>;
  replaceCredential(
    environmentId: string,
    credentialId: string,
    apiKey: string,
    modelId: string,
  ): Promise<string>;
  recheckCredential(environmentId: string, credentialId: string): Promise<string>;
  disconnectCredential(
    environmentId: string,
    credentialId: string,
    replacementJson: string,
  ): Promise<string>;
  getCredentialBalance(environmentId: string, credentialId: string): Promise<string>;
  discoverCustomModels(
    environmentId: string,
    baseUrl: string,
    protocol: string,
    apiKey: string,
  ): Promise<string>;
  getQuota(environmentId: string): Promise<string>;
  startCodingPlanSignIn(environmentId: string, codingPlan: string): Promise<string>;
}

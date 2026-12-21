import { ClientAssertionCredential, ClientSecretCredential, DefaultAzureCredential, ManagedIdentityCredential, type TokenCredential } from '@azure/identity';
import type { Config } from './config.js';

/**
 * Credential for Azure resources in the hosting tenant (Table Storage, Log Analytics ingestion).
 * On Azure this is the app's managed identity. On a developer machine it falls back to az login.
 */
export function hostCredential(cfg: Config): TokenCredential {
  return cfg.managedIdentityClientId
    ? new ManagedIdentityCredential({ clientId: cfg.managedIdentityClientId })
    : new DefaultAzureCredential();
}

/**
 * A signed assertion from the hosting managed identity, used in place of a client secret.
 * The app registration in the external tenant trusts it through a federated identity credential.
 */
export function managedIdentityAssertion(cfg: Config): () => Promise<string> {
  const mi = cfg.managedIdentityClientId ? new ManagedIdentityCredential({ clientId: cfg.managedIdentityClientId }) : new ManagedIdentityCredential();
  return async () => {
    const t = await mi.getToken('api://AzureADTokenExchange/.default');
    return t.token;
  };
}

/**
 * Credential for Microsoft Graph in the external tenant.
 * A managed identity lives in the hosting tenant, so on its own it cannot call Graph in a different
 * (external) tenant. "federated" mode exchanges the managed identity's token for an app token there.
 */
export function graphCredential(cfg: Config): TokenCredential {
  if (cfg.credentialMode === 'federated') {
    return new ClientAssertionCredential(cfg.graph.tenantId, cfg.graph.clientId, managedIdentityAssertion(cfg));
  }
  return new ClientSecretCredential(cfg.graph.tenantId, cfg.graph.clientId, cfg.graph.clientSecret);
}

import { Audit, logAnalyticsSink, type AuditSink } from './audit.js';
import type { Deps } from './app.js';
import type { Config } from './config.js';
import { graphCredential, hostCredential, managedIdentityAssertion } from './credentials.js';
import { GraphDirectory } from './directory/graph.js';
import { MockDirectory } from './directory/mock.js';
import { Oidc } from './oidc.js';
import { DemoMailer, NoMailer, acsMailer, lifecycleFor, type Mailer } from './services.js';
import { SessionStore } from './session.js';
import { TableSharedState, sharedStateFor } from './store/shared.js';
import { MemoryStore, TableStore, type Store } from './store/index.js';

/** Builds the real services for the configured mode. */
export async function buildDeps(cfg: Config, onError: (e: unknown, where: string) => void): Promise<Deps> {
  const demo = cfg.mode === 'demo';

  let store: Store;
  if (cfg.storage.connectionString) store = new TableStore({ connectionString: cfg.storage.connectionString });
  else if (cfg.storage.endpoint) store = new TableStore({ endpoint: cfg.storage.endpoint, credential: hostCredential(cfg) });
  else store = new MemoryStore();

  // With storage configured, sessions and sign-ins in progress are shared, so more than one copy can run.
  let shared: TableSharedState | undefined;
  if (cfg.storage.connectionString) shared = sharedStateFor({ connectionString: cfg.storage.connectionString });
  else if (cfg.storage.endpoint) shared = sharedStateFor({ endpoint: cfg.storage.endpoint, credential: hostCredential(cfg) });

  let sink: AuditSink | null = null;
  if (cfg.logs.endpoint && cfg.logs.ruleId) sink = await logAnalyticsSink(cfg.logs.endpoint, cfg.logs.ruleId, cfg.logs.stream, hostCredential(cfg));

  let mailer: Mailer;
  if (cfg.mail.connectionString && cfg.mail.sender) mailer = await acsMailer(cfg.mail.connectionString, cfg.mail.sender);
  else mailer = demo ? new DemoMailer() : new NoMailer();

  return {
    cfg,
    directory: demo ? new MockDirectory() : new GraphDirectory(cfg, graphCredential(cfg)),
    store,
    audit: new Audit(cfg.appId, store, sink, onError),
    sessions: new SessionStore(cfg.sessionIdleSeconds, cfg.sessionMaxSeconds, shared),
    oidc: demo ? null : new Oidc(cfg, cfg.credentialMode === 'federated' ? managedIdentityAssertion(cfg) : undefined, shared),
    lifecycle: lifecycleFor(cfg),
    mailer,
    onError,
  };
}

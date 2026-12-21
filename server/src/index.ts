import path from 'node:path';
import { createApp } from './app.js';
import { ROOT, loadConfig } from './config.js';
import { buildDeps } from './deps.js';

for (const file of ['.env.local', '.env']) {
  try {
    process.loadEnvFile(path.join(ROOT, file));
  } catch {
    // no such file: the environment already holds the settings
  }
}

const cfg = loadConfig();

type Insights = { defaultClient?: { trackException(t: { exception: Error; properties?: Record<string, string> }): void } };
let insights: Insights | undefined;
if (cfg.appInsights) {
  // Operational diagnostics: requests, dependencies (Graph, storage) and exceptions.
  const ai = (await import('applicationinsights')).default;
  ai.setup(cfg.appInsights).setAutoCollectRequests(true).setAutoCollectDependencies(true).setAutoCollectExceptions(true).setAutoCollectConsole(false).start();
  insights = ai as unknown as Insights;
}

const onError = (e: unknown, where: string) => {
  const err = e instanceof Error ? e : new Error(String(e));
  console.error(JSON.stringify({ level: 'error', where, message: err.message }));
  insights?.defaultClient?.trackException({ exception: err, properties: { where } });
};

const deps = await buildDeps(cfg, onError);
const app = createApp(deps);
setInterval(() => deps.sessions.sweep(), 60000).unref();

app.listen(cfg.port, () => {
  console.log(
    JSON.stringify({
      level: 'info',
      message: 'IHG Identity Hub is listening',
      url: cfg.baseUrl,
      mode: cfg.mode,
      store: cfg.storage.endpoint || cfg.storage.connectionString ? 'table' : 'memory',
      auditSink: cfg.logs.endpoint ? 'log-analytics' : 'none',
      lifecycle: deps.lifecycle.simulated ? 'simulated' : deps.lifecycle.configured ? 'webhook' : 'not-configured',
    }),
  );
});

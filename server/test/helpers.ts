import request from 'supertest';
import { createApp, type Deps } from '../src/app.js';
import { Audit } from '../src/audit.js';
import { loadConfig, type Config } from '../src/config.js';
import { DEMO_PEOPLE, MockDirectory } from '../src/directory/mock.js';
import type { Oidc } from '../src/oidc.js';
import { DemoMailer, SimulatedLifecycle } from '../src/services.js';
import { SessionStore, type SessionBackend } from '../src/session.js';
import { MemoryStore } from '../src/store/index.js';
import type { TableLike } from '../src/store/shared.js';

export const [AMELIA, ROHAN, CLAIRE, SAMUEL, NOOR] = DEMO_PEOPLE.map((p) => p.oid);

export function build(env: Record<string, string> = {}, extra: { oidc?: (cfg: Config) => Oidc; limits?: Deps['limits']; backend?: SessionBackend } = {}) {
  const cfg = loadConfig({ IDENTITY_MODE: 'demo', ...env });
  const store = new MemoryStore();
  const directory = new MockDirectory();
  const lifecycle = new SimulatedLifecycle();
  const mailer = new DemoMailer();
  const sessions = new SessionStore(cfg.sessionIdleSeconds, cfg.sessionMaxSeconds, extra.backend);
  const errors: string[] = [];
  const deps: Deps = {
    cfg,
    directory,
    store,
    audit: new Audit(cfg.appId, store, null),
    sessions,
    oidc: extra.oidc ? extra.oidc(cfg) : null,
    lifecycle,
    mailer,
    limits: extra.limits || { general: 100000, sensitive: 100000 },
    onError: (_e, where) => errors.push(where),
  };
  return { app: createApp(deps), cfg, store, directory, lifecycle, mailer, sessions, errors };
}

export type Built = ReturnType<typeof build>;

/** A signed-in browser: keeps cookies and adds the CSRF token to every state-changing call. */
export async function signIn(b: Built, oid: string) {
  const agent = request.agent(b.app);
  await agent.post('/auth/demo/login').send({ oid }).expect(200);
  const refresh = async () => (await agent.get('/api/session').expect(200)).body.csrfToken as string;
  let csrf = await refresh();
  return {
    agent,
    get: (url: string) => agent.get(url),
    post: (url: string, body: object = {}) => agent.post(url).set('x-csrf-token', csrf).send(body),
    put: (url: string, body: object = {}) => agent.put(url).set('x-csrf-token', csrf).send(body),
    patch: (url: string, body: object = {}) => agent.patch(url).set('x-csrf-token', csrf).send(body),
    del: (url: string) => agent.delete(url).set('x-csrf-token', csrf),
    /** Makes the last authentication look older than the freshness window. */
    age: (seconds: number) => {
      for (const s of (b.sessions as unknown as { sessions: Map<string, { oid: string; authAt: number }> }).sessions.values()) if (s.oid === oid) s.authAt -= seconds;
    },
    stepUp: async () => {
      await agent.post('/auth/demo/stepup').set('x-csrf-token', csrf).send({}).expect(200);
      csrf = await refresh();
    },
  };
}

export const ops = (b: Built, oid: string) => b.store.all().filter((e) => e.userObjectId === oid).map((e) => `${e.operation}:${e.outcome}`);

/** An in-memory table that behaves like Azure Table Storage for the calls the shared store makes. */
export class FakeTable implements TableLike {
  rows = new Map<string, Record<string, unknown>>();
  failWrites = false;
  private missing() {
    return Object.assign(new Error('not found'), { statusCode: 404 });
  }
  async createTable() {}
  async upsertEntity(e: Record<string, unknown>) {
    if (this.failWrites) throw new Error('storage is down');
    this.rows.set(`${e.partitionKey}|${e.rowKey}`, { ...e });
  }
  async getEntity(pk: string, rk: string) {
    const row = this.rows.get(`${pk}|${rk}`);
    if (!row) throw this.missing();
    return { ...row };
  }
  async deleteEntity(pk: string, rk: string) {
    if (!this.rows.delete(`${pk}|${rk}`)) throw this.missing();
  }
  // Returns every row on purpose: the store must not rely on the filter alone.
  async *listEntities() {
    for (const row of [...this.rows.values()]) yield { ...row };
  }
  dump() {
    return JSON.stringify([...this.rows.entries()]);
  }
}


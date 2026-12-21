/**
 * Azure Static Web Apps entry point.
 *
 * A Static Web App only sends requests under /api to its functions, so this one function receives
 * every /api call and hands it to the same Express application the standalone server runs. Sign-in
 * routes are reached as /api/auth/... and passed on as /auth/...
 *
 * Azure runs several copies of this function. In tenant mode, sessions and sign-ins in progress are
 * kept in Table Storage (see store/shared.ts), which start() insists on. In demonstration mode the
 * sample data can be shared through one blob (see snapshotFor).
 */
import type { AddressInfo } from 'node:net';
import { app as functions, type Cookie, type HttpRequest, type HttpResponseInit } from '@azure/functions';
import { createApp, type Deps } from './app.js';
import { loadConfig } from './config.js';
import { buildDeps } from './deps.js';
import { MockDirectory } from './directory/mock.js';
import { DemoMailer } from './services.js';
import { MemoryStore } from './store/index.js';

const onError = (e: unknown, where: string) => {
  const err = e instanceof Error ? e : new Error(String(e));
  console.error(JSON.stringify({ level: 'error', where, message: err.message }));
};

/**
 * Demonstration snapshot.
 *
 * Azure may run several copies of this function, each with its own memory. In demonstration mode,
 * when HUB_STATE_CONNECTION is set, the sessions and the sample data are kept in one blob that every
 * copy reads before a request and writes after a change. It holds invented people only.
 * It is not used in tenant mode, which uses Table Storage instead.
 */
interface Snapshot {
  pull(): Promise<void>;
  /** False when another copy wrote first; the caller reloads and runs the request again. */
  push(): Promise<boolean>;
}

async function snapshotFor(deps: Deps): Promise<Snapshot | null> {
  const conn = process.env.HUB_STATE_CONNECTION;
  if (!conn || deps.cfg.mode !== 'demo') return null;
  if (!(deps.directory instanceof MockDirectory) || !(deps.store instanceof MemoryStore) || !(deps.mailer instanceof DemoMailer)) return null;
  const { directory, store, mailer, sessions } = deps;
  const { BlobServiceClient } = await import('@azure/storage-blob');
  const container = BlobServiceClient.fromConnectionString(conn).getContainerClient('hub-demo-state');
  await container.createIfNotExists();
  const blob = container.getBlockBlobClient('state.json');

  const dump = () => ({ sessions: sessions.dump(), directory: directory.dump(), store: store.dump(), outbox: mailer.outbox });
  // "Last seen" moves on every request; only count it as a change once a minute.
  const fingerprint = () => JSON.stringify(dump(), (k, v) => (k === 'lastSeen' ? Math.floor(v / 60) : v));
  let etag: string | undefined;
  let saved = '';

  return {
    async pull() {
      try {
        const r = await blob.download(0, undefined, { conditions: etag ? { ifNoneMatch: etag } : undefined });
        const chunks: Buffer[] = [];
        for await (const c of r.readableStreamBody!) chunks.push(Buffer.from(c));
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ReturnType<typeof dump>;
        sessions.load(data.sessions);
        directory.load(data.directory);
        store.load(data.store);
        mailer.outbox = data.outbox;
        etag = r.etag;
        saved = fingerprint();
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        if (status !== 304 && status !== 404) throw e;
        if (status === 404 && etag) {
          // The blob was deleted on purpose: that is how the demonstration is reset to its starting data.
          sessions.load([]);
          directory.reset();
          store.load({ activity: [], deletions: [] });
          mailer.outbox = [];
          etag = undefined;
          saved = '';
        }
      }
    },
    async push() {
      const next = fingerprint();
      if (next === saved) return true;
      const body = JSON.stringify(dump());
      try {
        const r = await blob.upload(body, Buffer.byteLength(body), {
          blobHTTPHeaders: { blobContentType: 'application/json' },
          conditions: etag ? { ifMatch: etag } : { ifNoneMatch: '*' },
        });
        etag = r.etag;
        saved = next;
        return true;
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        if (status !== 412 && status !== 409) throw e;
        etag = undefined; // forces the next pull to reload, discarding what this copy just did
        return false;
      }
    },
  };
}

interface Running {
  port: number;
  snapshot: Snapshot | null;
}

let listening: Promise<Running> | undefined;
function start(req: HttpRequest): Promise<Running> {
  listening ??= (async () => {
    // Sensible defaults for this hosting, so a new Static Web App works before any setting is added.
    // The public address comes from the header Static Web Apps adds to every request it passes on.
    const explicitAddress = !!process.env.PUBLIC_BASE_URL;
    const seen = req.headers.get('x-ms-original-url') || req.url;
    process.env.PUBLIC_BASE_URL ||= 'https://' + new URL(seen).host;
    process.env.AUTH_PUBLIC_PATH ||= '/api/auth';
    process.env.TRUST_PROXY ||= 'true';
    process.env.HUB_HOSTED = 'true';
    const cfg = loadConfig();
    if (cfg.mode === 'entra') {
      // Azure runs several copies of this function. Real customers need sessions every copy can see.
      const problems: string[] = [];
      if (!explicitAddress) problems.push('PUBLIC_BASE_URL is required in tenant mode. The address is part of the sign-in redirect and the cross-site check, so it is not taken from the request.');
      if (!cfg.secureCookies) problems.push('PUBLIC_BASE_URL must be https.');
      if (!cfg.storage.connectionString && !cfg.storage.endpoint) problems.push('STORAGE_CONNECTION_STRING is required: tenant mode on Static Web Apps keeps sessions, sign-ins in progress, activity and deletion requests in Table Storage.');
      if (cfg.credentialMode === 'federated') problems.push('CREDENTIAL_MODE=federated needs a managed identity, which the built-in Static Web Apps function does not have. Use CREDENTIAL_MODE=secret here, or host the back end on App Service.');
      if (problems.length) throw new Error('Configuration problems:\n - ' + problems.join('\n - '));
    }
    const deps = await buildDeps(cfg, onError);
    const snapshot = await snapshotFor(deps);
    const server = createApp(deps);
    if (!snapshot) setInterval(() => deps.sessions.sweep(), 60000).unref();
    const port = await new Promise<number>((resolve, reject) => {
      const s = server.listen(0, '127.0.0.1', () => resolve((s.address() as AddressInfo).port));
      s.on('error', reject);
    });
    return { port, snapshot };
  })();
  listening.catch(() => (listening = undefined));
  return listening;
}

/** With a snapshot, requests on one copy run one at a time so each sees the state the last one left. */
let line: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = line.then(work, work);
  line = run.catch(() => undefined);
  return run;
}

const DROP_REQUEST = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'accept-encoding']);
const DROP_RESPONSE = new Set(['connection', 'content-length', 'transfer-encoding', 'content-encoding', 'keep-alive', 'set-cookie']);

function toCookie(line: string): Cookie {
  const [pair, ...attrs] = line.split(';');
  const eq = pair.indexOf('=');
  const c: Cookie = { name: pair.slice(0, eq).trim(), value: decodeURIComponent(pair.slice(eq + 1).trim()) };
  for (const raw of attrs) {
    const [k, v = ''] = raw.trim().split('=');
    const key = k.toLowerCase();
    if (key === 'path') c.path = v;
    else if (key === 'max-age') c.maxAge = Number(v);
    else if (key === 'expires') c.expires = new Date(raw.trim().slice(8));
    else if (key === 'httponly') c.httpOnly = true;
    else if (key === 'secure') c.secure = true;
    else if (key === 'samesite') c.sameSite = v === 'Strict' ? 'Strict' : v === 'None' ? 'None' : 'Lax';
  }
  return c;
}

async function handle(req: HttpRequest): Promise<HttpResponseInit> {
  const { port, snapshot } = await start(req);
  if (!snapshot) return forward(req, port, await readBody(req));
  const body = await readBody(req);
  return inTurn(async () => {
    for (let attempt = 1; ; attempt++) {
      await snapshot.pull();
      const out = await forward(req, port, body);
      if ((await snapshot.push()) || attempt === 5) return out;
    }
  });
}

async function readBody(req: HttpRequest): Promise<Buffer | undefined> {
  return req.method !== 'GET' && req.method !== 'HEAD' ? Buffer.from(await req.arrayBuffer()) : undefined;
}

async function forward(req: HttpRequest, port: number, body?: Buffer): Promise<HttpResponseInit> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/auth(\/|$)/, '/auth$1');

  const headers: Record<string, string> = {};
  for (const [k, v] of req.headers.entries()) if (!DROP_REQUEST.has(k.toLowerCase())) headers[k] = v;

  const r = await fetch(`http://127.0.0.1:${port}${path}${url.search}`, { method: req.method, headers, body: body ? new Uint8Array(body) : undefined, redirect: 'manual' });

  const out: Record<string, string> = {};
  r.headers.forEach((v, k) => {
    if (!DROP_RESPONSE.has(k.toLowerCase())) out[k] = v;
  });
  return {
    status: r.status,
    headers: out,
    cookies: r.headers.getSetCookie().map(toCookie),
    body: Buffer.from(await r.arrayBuffer()),
  };
}

functions.http('hub', {
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  authLevel: 'anonymous',
  route: '{*path}',
  handler: handle,
});

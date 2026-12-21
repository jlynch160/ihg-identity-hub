import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { Transaction } from '../src/oidc.js';
import { now } from '../src/session.js';
import { TableSharedState } from '../src/store/shared.js';
import { AMELIA, FakeTable, build } from './helpers.js';

/** Two copies of the back end, as Azure runs them, sharing one table and nothing else. */
function twoCopies() {
  const table = new FakeTable();
  const a = build({}, { backend: new TableSharedState(table) });
  const b = build({}, { backend: new TableSharedState(table) });
  return { table, a, b };
}

const cookieOf = (res: request.Response) => {
  const lines = ([] as string[]).concat(res.headers['set-cookie'] || []);
  const line = lines.find((c) => c.startsWith('ihg_sid=') && !c.startsWith('ihg_sid=;'));
  return line ? line.split(';')[0] : '';
};

async function signInOn(app: Parameters<typeof request>[0], oid = AMELIA) {
  const res = await request(app).post('/auth/demo/login').send({ oid }).expect(200);
  const cookie = cookieOf(res);
  expect(cookie).not.toBe('');
  return cookie;
}
const csrfOn = async (app: Parameters<typeof request>[0], cookie: string) => (await request(app).get('/api/session').set('Cookie', cookie).expect(200)).body.csrfToken as string;

describe('sessions shared between copies of the back end', () => {
  it('a sign-in on one copy is honoured by the other', async () => {
    const { a, b } = twoCopies();
    const cookie = await signInOn(a.app);
    const me = await request(b.app).get('/api/me').set('Cookie', cookie).expect(200);
    expect(me.body.objectId).toBe(AMELIA);
  });

  it('never writes the session id to storage', async () => {
    const { a, table } = twoCopies();
    const cookie = await signInOn(a.app);
    const id = cookie.split('=')[1];
    expect(table.rows.size).toBe(1);
    expect(table.dump()).not.toContain(id);
  });

  it('a sign-out on one copy ends the session on the other', async () => {
    const { a, b } = twoCopies();
    const cookie = await signInOn(a.app);
    await request(b.app).get('/api/me').set('Cookie', cookie).expect(200);
    await request(a.app).post('/auth/logout').set('Cookie', cookie).set('x-csrf-token', await csrfOn(a.app, cookie)).send({}).expect(200);
    await request(b.app).get('/api/me').set('Cookie', cookie).expect(401);
  });

  it('a step-up on one copy replaces the session id everywhere', async () => {
    const { a, b } = twoCopies();
    const old = await signInOn(a.app);
    const res = await request(b.app).post('/auth/demo/stepup').set('Cookie', old).set('x-csrf-token', await csrfOn(a.app, old)).send({}).expect(200);
    const fresh = cookieOf(res);
    expect(fresh).not.toBe(old);
    await request(a.app).get('/api/me').set('Cookie', old).expect(401);
    await request(a.app).get('/api/me').set('Cookie', fresh).expect(200);
  });

  it('carries a change in progress across copies: an email change started on one is confirmed on the other', async () => {
    const { a, b } = twoCopies();
    const cookie = await signInOn(a.app);
    const csrf = await csrfOn(a.app, cookie);
    await request(a.app).post('/api/email-change/start').set('Cookie', cookie).set('x-csrf-token', csrf).send({ email: 'amelia.moved@example.com' }).expect(200);
    const code = a.mailer.outbox[0].text.match(/\d{6}/)![0];
    const done = await request(b.app).post('/api/email-change/confirm').set('Cookie', cookie).set('x-csrf-token', csrf).send({ code }).expect(200);
    expect(done.body.email).toBe('amelia.moved@example.com');
  });

  it('the freshness check uses the shared value, so an old sign-in is refused on every copy', async () => {
    const { a, b, table } = twoCopies();
    const cookie = await signInOn(a.app);
    const csrf = await csrfOn(a.app, cookie);
    // Age the stored authentication time, as if the sign-in happened 16 minutes ago.
    for (const [key, row] of table.rows) {
      const data = JSON.parse(String(row.json));
      data.authAt -= 16 * 60;
      table.rows.set(key, { ...row, json: JSON.stringify(data) });
    }
    const res = await request(b.app).post('/api/email-change/start').set('Cookie', cookie).set('x-csrf-token', csrf).send({ email: 'x@example.com' });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('fresh_auth_required');
  });

  it('a deletion request on one copy ends every session of that customer on all copies', async () => {
    const { a, b, table } = twoCopies();
    const first = await signInOn(a.app);
    const second = await signInOn(b.app);
    const other = await signInOn(b.app, '22222222-2222-4222-8222-222222222222');
    const res = await request(a.app).post('/api/deletion').set('Cookie', first).set('x-csrf-token', await csrfOn(a.app, first)).send({ confirm: 'DELETE', understood: true });
    expect([200, 201, 202]).toContain(res.status);
    await request(b.app).get('/api/me').set('Cookie', second).expect(401);
    await request(a.app).get('/api/me').set('Cookie', first).expect(401);
    await request(a.app).get('/api/me').set('Cookie', other).expect(200);
    expect(table.rows.size).toBe(1);
  });

  it('does not report success when the session change could not be stored', async () => {
    const { a, table } = twoCopies();
    table.failWrites = true;
    const res = await request(a.app).post('/auth/demo/login').send({ oid: AMELIA });
    expect(res.status).toBe(503);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(a.errors).toContain('session.flush');
  });

  it('removes idle sessions and expired sign-ins from storage', async () => {
    const table = new FakeTable();
    const shared = new TableSharedState(table);
    const base = { oid: AMELIA, name: 'A', email: 'a@example.com', createdAt: now(), authAt: now(), acrs: [], csrf: 'c' };
    await shared.save({ ...base, id: 'old-session', lastSeen: now() - 5000 });
    await shared.save({ ...base, id: 'live-session', lastSeen: now() });
    await shared.put({ state: 'old-signin', nonce: 'n', verifier: 'v', binding: 'b', purpose: 'login', returnTo: '/', expires: now() - 10 });
    await shared.purge(now() - 1800);
    expect(await shared.load('old-session')).toBeUndefined();
    expect((await shared.load('live-session'))?.id).toBe('live-session');
    expect(table.rows.size).toBe(1);
  });
});

describe('sign-ins in progress shared between copies', () => {
  const tx = (state: string): Transaction => ({ state, nonce: 'n', verifier: 'pkce-verifier', binding: 'b', purpose: 'login', returnTo: '/profile', expires: now() + 600 });

  it('a sign-in started on one copy can be completed on another, once only', async () => {
    const table = new FakeTable();
    const a = new TableSharedState(table);
    const b = new TableSharedState(table);
    await a.put(tx('state-value-1'));
    expect(table.dump()).not.toContain('state-value-1');
    const got = await b.take('state-value-1');
    expect(got).toMatchObject({ state: 'state-value-1', verifier: 'pkce-verifier', returnTo: '/profile' });
    expect(await a.take('state-value-1')).toBeUndefined();
    expect(await b.take('never-issued')).toBeUndefined();
  });
});

describe('hosted configuration', () => {
  it('drops the local development origin when hosted', () => {
    expect(loadConfig({ IDENTITY_MODE: 'demo' }).hosted).toBe(false);
    expect(loadConfig({ IDENTITY_MODE: 'demo', HUB_HOSTED: 'true' }).hosted).toBe(true);
  });

  it('accepts HUB_MODE where the name IDENTITY_MODE is not allowed', () => {
    expect(() => loadConfig({ HUB_MODE: 'entra' })).toThrow(/OIDC_AUTHORITY/);
  });
});

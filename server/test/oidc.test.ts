import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Oidc } from '../src/oidc.js';
import { TableSharedState } from '../src/store/shared.js';
import { AMELIA, FakeTable, ROHAN, build, ops } from './helpers.js';

/**
 * A stand-in identity provider that behaves like the External ID endpoints the portal uses:
 * discovery, signing keys and a token endpoint that checks the PKCE verifier and client secret.
 */
const idp = { url: '', next: {} as Record<string, unknown>, audience: 'portal-client', lastTokenRequest: new URLSearchParams(), challenge: '' };
let server: http.Server;
let privateKey: CryptoKey;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey as CryptoKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  server = http.createServer(async (req, res) => {
    const json = (o: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(o));
    if (req.url === '/t/v2.0/.well-known/openid-configuration') {
      return json({ issuer: idp.url + '/t/v2.0', authorization_endpoint: idp.url + '/authorize', token_endpoint: idp.url + '/token', jwks_uri: idp.url + '/keys', end_session_endpoint: idp.url + '/logout' });
    }
    if (req.url === '/keys') return json({ keys: [jwk] });
    if (req.url === '/token' && req.method === 'POST') {
      let body = '';
      for await (const c of req) body += c;
      const p = new URLSearchParams(body);
      idp.lastTokenRequest = p;
      const pkceOk = createHash('sha256').update(p.get('code_verifier') || '').digest('base64url') === idp.challenge;
      if (p.get('client_secret') !== 's3cret' || !pkceOk || p.get('code') !== 'good-code') return json({ error: 'invalid_grant' }, 400);
      const now = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({ ...idp.next })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(idp.url + '/t/v2.0')
        .setAudience(idp.audience)
        .setIssuedAt(now)
        .setExpirationTime(now + 300)
        .sign(privateKey);
      return json({ id_token: token, token_type: 'Bearer' });
    }
    json({}, 404);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  idp.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

function portal(env: Record<string, string> = {}) {
  idp.audience = 'portal-client';
  return build(
    { IDENTITY_MODE: 'entra', OIDC_AUTHORITY: idp.url + '/t/v2.0', OIDC_CLIENT_ID: 'portal-client', OIDC_CLIENT_SECRET: 's3cret', GRAPH_TENANT_ID: 't', FEATURE_PASSKEY_REMOVE: 'true', ...env },
    { oidc: (cfg) => new Oidc(cfg) },
  );
}

/** Follows /auth/login or /auth/stepup to the provider, then returns as the provider would. */
async function roundTrip(agent: ReturnType<typeof request.agent>, start: string, claims: Record<string, unknown>, tamper: { state?: string; nonce?: string; code?: string } = {}) {
  const begin = await agent.get(start).expect(302);
  const q = new URL(begin.headers.location).searchParams;
  idp.challenge = q.get('code_challenge')!;
  idp.next = { nonce: tamper.nonce ?? q.get('nonce'), ...claims };
  const back = await agent.get('/auth/callback').query({ code: tamper.code ?? 'good-code', state: tamper.state ?? q.get('state') });
  return { authorize: q, back };
}

const csrfOf = async (agent: ReturnType<typeof request.agent>) => (await agent.get('/api/session')).body.csrfToken as string;

describe('sign-in with the authorization code flow and PKCE', () => {
  it('sends a compliant request and signs the customer in from a verified ID token', async () => {
    const b = portal();
    const agent = request.agent(b.app);
    const { authorize, back } = await roundTrip(agent, '/auth/login?return=/security', { oid: AMELIA, name: 'Amelia Hart', email: 'amelia.hart@example.com', auth_time: Math.floor(Date.now() / 1000) });
    expect(authorize.get('response_type')).toBe('code');
    expect(authorize.get('code_challenge_method')).toBe('S256');
    expect(authorize.get('scope')).toContain('openid');
    expect(authorize.get('state')!.length).toBeGreaterThan(30);
    expect(authorize.get('redirect_uri')).toBe(b.cfg.baseUrl + '/auth/callback');
    expect(idp.lastTokenRequest.get('grant_type')).toBe('authorization_code');
    expect(back.status).toBe(302);
    expect(back.headers.location).toBe('/security');
    const session = (await agent.get('/api/session')).body;
    expect(session.authenticated).toBe(true);
    expect(session.user.name).toBe('Amelia Hart');
    expect(session.fresh.isFresh).toBe(true);
    expect((await agent.get('/api/me').expect(200)).body.objectId).toBe(AMELIA);
    expect(ops(b, AMELIA)).toContain('session.signin:success');
  });

  it('treats a sign-in with no auth_time claim as not fresh', async () => {
    const b = portal();
    const agent = request.agent(b.app);
    await roundTrip(agent, '/auth/login', { oid: AMELIA, name: 'Amelia Hart' });
    const session = (await agent.get('/api/session')).body;
    expect(session.authenticated).toBe(true);
    expect(session.fresh.isFresh).toBe(false);
    await agent.delete('/api/security/passkeys/pk-a1').set('x-csrf-token', session.csrfToken).expect(401);
  });

  it('treats an old auth_time as not fresh', async () => {
    const b = portal();
    const agent = request.agent(b.app);
    await roundTrip(agent, '/auth/login', { oid: AMELIA, auth_time: Math.floor(Date.now() / 1000) - 1000 });
    expect((await agent.get('/api/session')).body.fresh.isFresh).toBe(false);
  });

  it.each([
    ['an unknown state', { state: 'made-up' }],
    ['a nonce that does not match', { nonce: 'other' }],
    ['a code the provider rejects', { code: 'stolen-code' }],
  ])('refuses %s', async (_name, tamper) => {
    const b = portal();
    const agent = request.agent(b.app);
    const { back } = await roundTrip(agent, '/auth/login', { oid: AMELIA }, tamper);
    expect(back.headers.location).toMatch(/^\/\?signin=/);
    expect((await agent.get('/api/session')).body.authenticated).toBe(false);
  });

  it('refuses a token issued for a different application', async () => {
    const b = portal();
    const agent = request.agent(b.app);
    const begin = await agent.get('/auth/login').expect(302);
    const q = new URL(begin.headers.location).searchParams;
    idp.challenge = q.get('code_challenge')!;
    idp.next = { nonce: q.get('nonce'), oid: AMELIA };
    idp.audience = 'some-other-app';
    const back = await agent.get('/auth/callback').query({ code: 'good-code', state: q.get('state') });
    expect(back.headers.location).toBe('/?signin=signin_failed');
    expect((await agent.get('/api/session')).body.authenticated).toBe(false);
  });

  it('refuses a callback in a browser that did not start the sign-in', async () => {
    const b = portal();
    const victim = request.agent(b.app);
    const begin = await request.agent(b.app).get('/auth/login').expect(302);
    const q = new URL(begin.headers.location).searchParams;
    idp.challenge = q.get('code_challenge')!;
    idp.next = { nonce: q.get('nonce'), oid: ROHAN };
    const back = await victim.get('/auth/callback').query({ code: 'good-code', state: q.get('state') });
    expect(back.headers.location).toBe('/?signin=signin_expired');
    expect((await victim.get('/api/session')).body.authenticated).toBe(false);
  });

  it('never redirects off the site after sign-in', async () => {
    const b = portal();
    for (const bad of ['https://evil.example', '//evil.example', '/\\evil.example']) {
      const agent = request.agent(b.app);
      const { back } = await roundTrip(agent, '/auth/login?return=' + encodeURIComponent(bad), { oid: AMELIA });
      expect(back.headers.location).toBe('/');
    }
  });
});

describe('step-up', () => {
  it('forces a new authentication with the configured authentication context, then allows the change', async () => {
    const b = portal({ STEPUP_AUTH_CONTEXT: 'c3' });
    const agent = request.agent(b.app);
    await roundTrip(agent, '/auth/login', { oid: AMELIA, auth_time: Math.floor(Date.now() / 1000) });
    // recent sign-in, but the context has not been satisfied yet
    await agent.delete('/api/security/passkeys/pk-a1').set('x-csrf-token', await csrfOf(agent)).expect(401);

    const { authorize, back } = await roundTrip(agent, '/auth/stepup?return=/security', { oid: AMELIA, acrs: ['c3'] });
    expect(authorize.get('prompt')).toBe('login');
    expect(authorize.get('max_age')).toBe('0');
    expect(JSON.parse(authorize.get('claims')!)).toEqual({ id_token: { acrs: { essential: true, value: 'c3' } } });
    expect(back.headers.location).toBe('/security');
    await agent.delete('/api/security/passkeys/pk-a1').set('x-csrf-token', await csrfOf(agent)).expect(200);
    expect(ops(b, AMELIA)).toEqual(expect.arrayContaining(['passkey.remove:refused', 'session.stepup:success', 'passkey.remove:success']));
  });

  it('stays locked when the provider does not return the required context', async () => {
    const b = portal({ STEPUP_AUTH_CONTEXT: 'c3' });
    const agent = request.agent(b.app);
    await roundTrip(agent, '/auth/login', { oid: AMELIA });
    await roundTrip(agent, '/auth/stepup', { oid: AMELIA });
    await agent.delete('/api/security/passkeys/pk-a1').set('x-csrf-token', await csrfOf(agent)).expect(401);
  });

  it('ends the session if a different account answers the step-up', async () => {
    const b = portal();
    const agent = request.agent(b.app);
    await roundTrip(agent, '/auth/login', { oid: AMELIA });
    const { back } = await roundTrip(agent, '/auth/stepup', { oid: ROHAN });
    expect(back.headers.location).toBe('/?signin=account_mismatch');
    expect((await agent.get('/api/session')).body.authenticated).toBe(false);
    expect(ops(b, AMELIA)).toContain('session.stepup:refused');
  });

  it('signs out through the provider', async () => {
    const b = portal();
    const agent = request.agent(b.app);
    await roundTrip(agent, '/auth/login', { oid: AMELIA });
    const res = await agent.post('/auth/logout').set('x-csrf-token', await csrfOf(agent)).send({}).expect(200);
    expect(res.body.redirect).toContain(idp.url + '/logout?post_logout_redirect_uri=');
    expect((await agent.get('/api/session')).body.authenticated).toBe(false);
  });
});

describe('sign-in across two copies of the back end', () => {
  it('completes on a different copy from the one that started it, and the session works on both', async () => {
    idp.audience = 'portal-client';
    const table = new FakeTable();
    const env = { IDENTITY_MODE: 'entra', OIDC_AUTHORITY: idp.url + '/t/v2.0', OIDC_CLIENT_ID: 'portal-client', OIDC_CLIENT_SECRET: 's3cret', GRAPH_TENANT_ID: 't' };
    const copy = () => {
      const shared = new TableSharedState(table);
      return build(env, { oidc: (cfg) => new Oidc(cfg, undefined, shared), backend: shared });
    };
    const a = copy();
    const b = copy();

    const begin = await request(a.app).get('/auth/login?return=/profile').expect(302);
    const q = new URL(begin.headers.location).searchParams;
    const binding = ([] as string[]).concat(begin.headers['set-cookie']).map((c) => c.split(';')[0]).join('; ');
    idp.challenge = q.get('code_challenge')!;
    idp.next = { nonce: q.get('nonce'), oid: AMELIA, name: 'Amelia Hart', email: 'amelia.hart@example.com', auth_time: Math.floor(Date.now() / 1000) };

    const back = await request(b.app).get('/auth/callback').set('Cookie', binding).query({ code: 'good-code', state: q.get('state') }).expect(302);
    expect(back.headers.location).toBe('/profile');
    const sid = ([] as string[]).concat(back.headers['set-cookie']).map((c) => c.split(';')[0]).find((c) => c.startsWith('ihg_sid=') && c.length > 12)!;
    expect((await request(a.app).get('/api/session').set('Cookie', sid)).body.authenticated).toBe(true);
    expect((await request(b.app).get('/api/session').set('Cookie', sid)).body.authenticated).toBe(true);

    // The same response cannot be replayed on either copy.
    const replay = await request(a.app).get('/auth/callback').set('Cookie', binding).query({ code: 'good-code', state: q.get('state') }).expect(302);
    expect(replay.headers.location).toContain('signin=signin_expired');
  });
});

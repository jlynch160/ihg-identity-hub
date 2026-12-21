import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { sanitize } from '../src/audit.js';
import { loadConfig } from '../src/config.js';
import { AMELIA, CLAIRE, NOOR, ROHAN, build, ops, signIn } from './helpers.js';

describe('sign-in and session', () => {
  it('refuses the API without a session', async () => {
    const b = build();
    const res = await request(b.app).get('/api/me').expect(401);
    expect(res.body.error).toBe('not_signed_in');
  });

  it('gives the browser an HttpOnly cookie and no token', async () => {
    const b = build();
    const res = await request(b.app).post('/auth/demo/login').send({ oid: AMELIA }).expect(200);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/ihg_sid=.+HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(JSON.stringify(res.body)).not.toMatch(/token/i);
  });

  it('refuses state-changing calls without the CSRF token, or from another origin', async () => {
    const b = build();
    const u = await signIn(b, AMELIA);
    await u.agent.patch('/api/me/profile').send({ city: 'Boston' }).expect(403);
    const res = await u.patch('/api/me/profile', { city: 'Boston' }).set('origin', 'https://evil.example').expect(403);
    expect(res.body.error).toBe('bad_origin');
    expect((await u.get('/api/me')).body.profile.city).toBe('Atlanta');
  });

  it('sends security headers', async () => {
    const res = await request(build().app).get('/api/session');
    expect(res.headers['content-security-policy']).toContain("script-src 'self'");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('profile', () => {
  it('updates allowed attributes and audits the attribute names, not the values', async () => {
    const b = build();
    const u = await signIn(b, AMELIA);
    const res = await u.patch('/api/me/profile', { displayName: 'Amelia J Hart', city: 'Savannah' }).expect(200);
    expect(res.body.changed).toEqual(['displayName', 'city']);
    expect((await u.get('/api/me')).body.profile.displayName).toBe('Amelia J Hart');
    const event = b.store.all().find((e) => e.operation === 'profile.update')!;
    expect(event.outcome).toBe('success');
    expect(event.metadata.attributes).toEqual(['displayName', 'city']);
    expect(JSON.stringify(event)).not.toContain('Savannah');
    expect(event.correlationId).toBe(res.headers['x-correlation-id']);
    expect(event.applicationId).toBe('ihg-identity-hub');
  });

  it.each([
    ['persona', { persona: 'orgAdmin' }],
    ['organisationId', { organisationId: 'ORG-1' }],
    ['accountEnabled', { accountEnabled: false }],
    ['an extension attribute', { extension_abc_Persona: 'sponsor' }],
    ['id', { id: ROHAN, displayName: 'Hacked' }],
    ['a mix of allowed and governed', { city: 'Rome', lifecycleState: 'Active' }],
  ])('refuses a change to %s sent straight to the API', async (_name, body) => {
    const b = build();
    const u = await signIn(b, AMELIA);
    const before = await b.directory.getUser(AMELIA);
    const res = await u.patch('/api/me/profile', body).expect(403);
    expect(res.body.error).toBe('attribute_not_editable');
    expect(await b.directory.getUser(AMELIA)).toEqual(before);
    expect((await b.directory.getUser(ROHAN)).profile.displayName).toBe('Rohan Mehta');
    expect(ops(b, AMELIA)).toContain('profile.update:refused');
  });

  it('rejects markup and bad formats', async () => {
    const b = build();
    const u = await signIn(b, AMELIA);
    const res = await u.patch('/api/me/profile', { displayName: '<script>alert(1)</script>', preferredLanguage: 'english' }).expect(400);
    expect(Object.keys(res.body.fields)).toEqual(['displayName', 'preferredLanguage']);
  });

  it('EDITABLE_ATTRIBUTES can narrow the list but never widen it', async () => {
    const b = build({ EDITABLE_ATTRIBUTES: 'displayName,persona,accountEnabled' });
    expect(b.cfg.editable).toEqual(['displayName']);
    const u = await signIn(b, AMELIA);
    await u.patch('/api/me/profile', { city: 'Rome' }).expect(403);
    await u.patch('/api/me/profile', { persona: 'sponsor' }).expect(403);
  });
});

describe('persona rules are enforced by the back end', () => {
  it('a partner cannot request deletion even by calling the API directly', async () => {
    const b = build();
    const u = await signIn(b, ROHAN);
    const res = await u.post('/api/deletion', { confirm: 'DELETE', understood: true }).expect(403);
    expect(res.body.error).toBe('not_permitted');
    expect(b.lifecycle.sent).toHaveLength(0);
    expect(ops(b, ROHAN)).toContain('deletion.request:refused');
  });

  it('an unrecognised persona is limited to viewing', async () => {
    const b = build();
    const u = await signIn(b, NOOR);
    const me = (await u.get('/api/me').expect(200)).body;
    expect(me.governed.persona.key).toBe('unknown');
    expect(me.editable).toEqual([]);
    await u.patch('/api/me/profile', { city: 'Doha' }).expect(403);
    await u.post('/api/security/password-reset').expect(403);
    await u.post('/api/deletion', { confirm: 'DELETE', understood: true }).expect(403);
  });

  it('a sponsor cannot start an email change', async () => {
    const b = build();
    const u = await signIn(b, CLAIRE);
    await u.post('/api/email-change/start', { email: 'new@example.com' }).expect(403);
  });
});

describe('fresh authentication', () => {
  it('refuses a sensitive change after 15 minutes, then allows it after step-up', async () => {
    const b = build();
    const u = await signIn(b, AMELIA);
    u.age(901);
    const res = await u.del('/api/security/passkeys/pk-a1').expect(401);
    expect(res.body.error).toBe('fresh_auth_required');
    expect((await u.get('/api/session')).body.fresh.isFresh).toBe(false);
    expect((await b.directory.listMethods(AMELIA)).items.some((m) => m.id === 'pk-a1')).toBe(true);

    await u.stepUp();
    await u.del('/api/security/passkeys/pk-a1').expect(200);
    expect((await b.directory.listMethods(AMELIA)).items.some((m) => m.id === 'pk-a1')).toBe(false);
    expect(ops(b, AMELIA)).toEqual(expect.arrayContaining(['passkey.remove:refused', 'session.stepup:success', 'passkey.remove:success']));
  });

  it('applies to every sensitive route', async () => {
    const b = build();
    const u = await signIn(b, AMELIA);
    u.age(901);
    await u.post('/api/security/passkeys/register').expect(401);
    await u.put('/api/security/recovery/phone', { phone: '+1 4045550199' }).expect(401);
    await u.del('/api/security/recovery/phone').expect(401);
    await u.post('/api/email-change/start', { email: 'new@example.com' }).expect(401);
    await u.del('/api/privacy/consents/grant-a1').expect(401);
    await u.post('/api/deletion', { confirm: 'DELETE', understood: true }).expect(401);
    await u.del('/api/deletion').expect(401);
    // ordinary profile edits do not need it
    await u.patch('/api/me/profile', { city: 'Macon' }).expect(200);
  });

  it('the window can be shortened but never extended past 15 minutes', () => {
    expect(loadConfig({ FRESH_AUTH_SECONDS: '3600' }).freshSeconds).toBe(900);
    expect(loadConfig({ FRESH_AUTH_SECONDS: '300' }).freshSeconds).toBe(300);
  });

  it('step-up replaces the session id', async () => {
    const b = build();
    const u = await signIn(b, AMELIA);
    const before = [...(b.sessions as any).sessions.keys()][0];
    await u.stepUp();
    const after = [...(b.sessions as any).sessions.keys()];
    expect(after).toHaveLength(1);
    expect(after[0]).not.toBe(before);
  });
});

describe('object-level authorization', () => {
  it("cannot remove another customer's passkey", async () => {
    const b = build();
    const u = await signIn(b, AMELIA);
    await u.del('/api/security/passkeys/pk-c1').expect(404);
    expect((await b.directory.listMethods(CLAIRE)).items.some((m) => m.id === 'pk-c1')).toBe(true);
    expect(ops(b, AMELIA)).toContain('passkey.remove:refused');
  });

  it("cannot withdraw another customer's consent", async () => {
    const b = build();
    const u = await signIn(b, AMELIA);
    await u.del('/api/privacy/consents/grant-r1').expect(404);
    expect((await b.directory.listConsents(ROHAN)).items).toHaveLength(1);
    await u.del('/api/privacy/consents/grant-a1').expect(200);
    expect((await b.directory.listConsents(AMELIA)).items.map((g) => g.id)).toEqual(['grant-a2']);
  });

  it('activity only ever shows the signed-in customer', async () => {
    const b = build();
    const a = await signIn(b, AMELIA);
    const r = await signIn(b, ROHAN);
    await a.patch('/api/me/profile', { city: 'Macon' }).expect(200);
    const events = (await r.get('/api/activity').expect(200)).body.events;
    expect(events.map((e: any) => e.operation)).toEqual(['session.signin']);
    expect((await a.get('/api/activity')).body.events.map((e: any) => e.operation)).toEqual(['profile.update', 'session.signin']);
  });
});

describe('recovery and email', () => {
  it('updates and removes the recovery phone, masked in the response', async () => {
    const b = build();
    const u = await signIn(b, ROHAN);
    await u.put('/api/security/recovery/phone', { phone: '02079460000' }).expect(400);
    await u.put('/api/security/recovery/phone', { phone: '+44 2079460000' }).expect(200);
    const methods = (await u.get('/api/security')).body.methods.items;
    const phone = methods.find((m: any) => m.kind === 'phone');
    expect(phone.detail).not.toContain('2079460000');
    await u.del('/api/security/recovery/phone').expect(200);
    expect(ops(b, ROHAN)).toEqual(expect.arrayContaining(['recovery.phone.update:success', 'recovery.phone.remove:success']));
  });

  it('changes the email only after the new address is proven, and never logs the code', async () => {
    const b = build();
    const u = await signIn(b, AMELIA);
    await u.post('/api/email-change/start', { email: 'Amelia.New@Example.com' }).expect(200);
    const text = (await u.get('/api/demo/mailbox')).body.message.text as string;
    const code = text.match(/\d{6}/)![0];
    const wrong = code === '000000' ? '000001' : '000000';
    expect((await u.post('/api/email-change/confirm', { code: wrong }).expect(400)).body.error).toBe('code_wrong');
    expect((await b.directory.getUser(AMELIA)).email).toBe('amelia.hart@example.com');
    await u.post('/api/email-change/confirm', { code }).expect(200);
    expect((await b.directory.getUser(AMELIA)).email).toBe('amelia.new@example.com');
    expect(JSON.stringify(b.store.all())).not.toContain(code);
    expect(JSON.stringify(b.store.all())).not.toContain('amelia.new');
    expect(b.mailer.outbox[0].to).toBe('amelia.hart@example.com'); // alert to the old address
    expect(ops(b, AMELIA)).toEqual(expect.arrayContaining(['email.change.request:success', 'email.change.complete:refused', 'email.change.complete:success']));
  });

  it('locks the code after five wrong attempts and refuses an address already in use', async () => {
    const b = build();
    const u = await signIn(b, AMELIA);
    await u.post('/api/email-change/start', { email: 'x@example.com' }).expect(200);
    const real = ((await u.get('/api/demo/mailbox')).body.message.text as string).match(/\d{6}/)![0];
    const wrong = real === '111111' ? '222222' : '111111';
    for (let i = 0; i < 5; i++) await u.post('/api/email-change/confirm', { code: wrong }).expect(400);
    expect((await u.post('/api/email-change/confirm', { code: real }).expect(400)).body.error).toBe('code_expired');

    await u.post('/api/email-change/start', { email: 'rohan.mehta@meridiantravel.example' }).expect(200);
    const code = ((await u.get('/api/demo/mailbox')).body.message.text as string).match(/\d{6}/)![0];
    expect((await u.post('/api/email-change/confirm', { code }).expect(409)).body.error).toBe('email_unavailable');
  });
});

describe('account deletion', () => {
  it('needs the typed confirmation', async () => {
    const b = build();
    const u = await signIn(b, AMELIA);
    await u.post('/api/deletion', { confirm: 'delete', understood: true }).expect(400);
    await u.post('/api/deletion', { confirm: 'DELETE' }).expect(400);
    expect(b.lifecycle.sent).toHaveLength(0);
  });

  it('creates a request, calls the workflow, revokes sessions, schedules by the retention period, audits, and deletes nothing itself', async () => {
    const b = build();
    const u = await signIn(b, AMELIA);
    const other = await signIn(b, AMELIA); // a second device
    const res = await u.post('/api/deletion', { confirm: 'DELETE', understood: true }).expect(201);
    const req = res.body.request;
    expect(req.status).toBe('scheduled');
    const days = (Date.parse(req.scheduledFor) - Date.parse(req.requestedAt)) / 86400000;
    expect(days).toBe(b.cfg.content.retention.days);
    expect(b.lifecycle.sent).toHaveLength(1);
    expect(b.lifecycle.sent[0]).toMatchObject({ action: 'deletion.requested', userObjectId: AMELIA, requestId: req.id, retentionDays: 30 });
    expect(b.directory.sessionsRevoked(AMELIA)).toBe(1);
    await u.get('/api/me').expect(401);
    await other.get('/api/me').expect(401);
    expect((await b.directory.getUser(AMELIA)).accountEnabled).toBe(true); // the portal never deletes or disables
    const event = b.store.all().find((e) => e.operation === 'deletion.request' && e.outcome === 'success')!;
    expect(event.metadata).toMatchObject({ requestId: req.id, retentionDays: 30, sessionsRevoked: true });

    // signing in again during the waiting period shows the request and allows cancelling it
    const again = await signIn(b, AMELIA);
    expect((await again.get('/api/privacy')).body.deletion.request.id).toBe(req.id);
    await again.post('/api/deletion', { confirm: 'DELETE', understood: true }).expect(409);
    await again.del('/api/deletion').expect(200);
    expect(b.lifecycle.sent[1].action).toBe('deletion.cancelled');
    expect((await again.get('/api/privacy')).body.deletion.request).toBeNull();
  });

  it('changes nothing when the workflow cannot be reached', async () => {
    const b = build();
    const u = await signIn(b, AMELIA);
    b.lifecycle.failNext = true;
    const res = await u.post('/api/deletion', { confirm: 'DELETE', understood: true }).expect(502);
    expect(res.body.error).toBe('workflow_unavailable');
    expect(b.directory.sessionsRevoked(AMELIA)).toBe(0);
    await u.get('/api/me').expect(200);
    expect((await u.get('/api/privacy')).body.deletion.request).toBeNull();
    expect(ops(b, AMELIA)).toContain('deletion.request:failure');
  });
});

describe('capabilities are reported, not assumed', () => {
  it('says so when the directory does not expose sign-in methods', async () => {
    const b = build();
    b.directory.methodsUnsupported = true;
    const u = await signIn(b, AMELIA);
    const sec = (await u.get('/api/security').expect(200)).body;
    expect(sec.methods).toEqual({ available: false, reason: 'unsupported', items: [] });
    expect(sec.passkeys.canRemove).toBe(false);
    expect(sec.recovery.canUpdate).toBe(false);
  });

  it('switched-off features refuse on the server', async () => {
    const b = build({ FEATURE_PASSKEY_REMOVE: 'false', FEATURE_CONSENT_REVOKE: 'false', FEATURE_RECOVERY_UPDATE: 'false', FEATURE_EMAIL_CHANGE: 'false' });
    const u = await signIn(b, AMELIA);
    await u.del('/api/security/passkeys/pk-a1').expect(409);
    await u.del('/api/privacy/consents/grant-a1').expect(409);
    await u.put('/api/security/recovery/phone', { phone: '+1 4045550199' }).expect(409);
    await u.post('/api/email-change/start', { email: 'a@b.co' }).expect(409);
  });

  it('entra mode leaves the unverified features off until they are switched on', () => {
    const cfg = loadConfig({ IDENTITY_MODE: 'entra', OIDC_AUTHORITY: 'https://x.ciamlogin.com/t/v2.0', OIDC_CLIENT_ID: 'c', OIDC_CLIENT_SECRET: 's', GRAPH_TENANT_ID: 't' });
    expect(cfg.features).toEqual({ passkeyRemove: false, recoveryUpdate: false, consentRevoke: false, emailChange: false });
  });
});

describe('protection and logging hygiene', () => {
  it('rate-limits sensitive actions', async () => {
    const b = build({}, { limits: { general: 1000, sensitive: 4 } });
    const u = await signIn(b, AMELIA);
    for (let i = 0; i < 4; i++) await u.post('/api/security/password-reset').expect(200);
    await u.post('/api/security/password-reset').expect(429);
  });

  it('strips secrets and odd values from audit metadata', () => {
    expect(
      sanitize({ password: 'hunter2', accessToken: 'abc', confirmationCode: '123456', recoverySecret: 'x', attributes: ['city', '<b>'], note: 'x'.repeat(500), nested: { a: 1 }, retentionDays: 30 }),
    ).toEqual({ attributes: ['city'], retentionDays: 30 });
  });

  it('refuses to start in demonstration mode in production unless that is explicit', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', IDENTITY_MODE: 'demo' })).toThrow(/demo/);
    expect(() => loadConfig({ NODE_ENV: 'production', IDENTITY_MODE: 'entra' })).toThrow(/OIDC_AUTHORITY/);
  });

  it('demonstration sign-in routes do not exist in entra mode', async () => {
    const b = build({ IDENTITY_MODE: 'entra', OIDC_AUTHORITY: 'https://x.ciamlogin.com/t/v2.0', OIDC_CLIENT_ID: 'c', OIDC_CLIENT_SECRET: 's', GRAPH_TENANT_ID: 't' });
    await request(b.app).post('/auth/demo/login').send({ oid: AMELIA }).expect(404);
    expect((await request(b.app).get('/api/session')).body.demoPeople).toBeUndefined();
  });
});

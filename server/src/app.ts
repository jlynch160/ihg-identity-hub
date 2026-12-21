import { randomInt, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import * as cookie from 'cookie';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { z } from 'zod';
import type { Audit } from './audit.js';
import { ROOT, type Config, type EditableAttribute, type Permission, type PersonaDef } from './config.js';
import { DEMO_PEOPLE, MockDirectory } from './directory/mock.js';
import { DirectoryError, type Directory, type DirectoryUser } from './directory/types.js';
import { HttpError, badRequest, forbidden, unavailable } from './errors.js';
import { Oidc, safeReturnTo } from './oidc.js';
import { DemoMailer, type Lifecycle, type Mailer } from './services.js';
import { SessionStore, now, safeEqual, sha256, type Session } from './session.js';
import type { DeletionRequest, Outcome, Store } from './store/index.js';

export interface Deps {
  cfg: Config;
  directory: Directory;
  store: Store;
  audit: Audit;
  sessions: SessionStore;
  oidc: Oidc | null;
  lifecycle: Lifecycle;
  mailer: Mailer;
  limits?: { general: number; sensitive: number };
  onError?: (e: unknown, where: string) => void;
}

interface Locals {
  cid: string;
  session?: Session;
  user?: DirectoryUser;
  persona?: { key: string; def: PersonaDef };
}

export function resolvePersona(cfg: Config, raw: string): { key: string; def: PersonaDef } {
  const p = cfg.personas;
  const value = raw.trim().toLowerCase();
  if (!value) {
    const def = p.personas[p.defaultPersona];
    return def ? { key: p.defaultPersona, def } : { key: 'unknown', def: p.unknownPersona };
  }
  for (const [key, def] of Object.entries(p.personas)) {
    if (key.toLowerCase() === value || (def.match || []).some((m) => m.toLowerCase() === value)) return { key, def };
  }
  return { key: 'unknown', def: p.unknownPersona };
}

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^<>\u0000-\u001f]*$/, 'contains characters that are not allowed');

const PROFILE_RULES: Record<EditableAttribute, z.ZodTypeAny> = {
  displayName: text(120).min(1),
  givenName: text(64).min(1),
  surname: text(64).min(1),
  preferredLanguage: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'must be a language tag such as en-US'),
  mobilePhone: z.union([z.literal(''), z.string().trim().regex(/^\+?[0-9][0-9 ()\-.]{5,22}$/, 'must be a phone number')]),
  streetAddress: text(120),
  city: text(60),
  state: text(60),
  postalCode: text(20),
  country: text(60),
};

const PHONE = z.string().regex(/^\+[1-9][0-9]{0,2} [0-9]{4,14}$/, 'Use the format +1 4045550142');

export function createApp(deps: Deps) {
  const { cfg, directory, store, audit, sessions, oidc, lifecycle, mailer } = deps;
  const report = deps.onError || (() => {});
  const limits = deps.limits || { general: 600, sensitive: 40 };
  const sidName = cfg.secureCookies ? '__Host-ihg_sid' : 'ihg_sid';
  const txName = cfg.secureCookies ? '__Host-ihg_tx' : 'ihg_tx';
  const demo = cfg.mode === 'demo';

  const app = express();
  app.disable('x-powered-by');
  if (cfg.trustProxy) app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          // The icon library creates one empty <style> element and fills it through the CSS object model.
          // This hash is the hash of an empty string, so it allows that empty element and no other inline style.
          'style-src': ["'self'", "'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='"],
          'img-src': ["'self'", 'data:'],
          'font-src': ["'self'"],
          'connect-src': ["'self'"],
          'form-action': ["'self'"],
          'frame-ancestors': ["'none'"],
          'base-uri': ["'self'"],
          'object-src': ["'none'"],
        },
      },
      referrerPolicy: { policy: 'no-referrer' },
      strictTransportSecurity: cfg.secureCookies ? { maxAge: 31536000, includeSubDomains: true } : false,
    }),
  );
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    if (demo) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  });

  const L = (res: Response) => res.locals as Locals;

  app.use((req, res, next) => {
    L(res).cid = randomUUID();
    res.setHeader('x-correlation-id', L(res).cid);
    const cookies = cookie.parse(req.headers.cookie || '');
    (req as Request & { tx?: string }).tx = cookies[txName];
    const id = cookies[sidName];
    if (!sessions.shared || !(req.path.startsWith('/api/') || req.path.startsWith('/auth/'))) {
      L(res).session = sessions.get(id);
      return next();
    }

    // Shared sessions: read this request's session from the shared store first, and write every
    // change back before the response leaves, so another copy of the back end can serve the next request.
    const end = res.end.bind(res) as (...args: unknown[]) => Response;
    res.end = ((...args: unknown[]) => {
      sessions.flush(L(res).session).then(
        () => end(...args),
        (e) => {
          // The change could not be stored, so the browser must not be told it worked.
          deps.onError?.(e, 'session.flush');
          if (res.headersSent) return end(...args);
          const body = JSON.stringify({ error: 'unavailable', message: 'We could not complete that just now. Please try again.', correlationId: L(res).cid });
          res.statusCode = 503;
          res.removeHeader('Set-Cookie');
          res.removeHeader('Location');
          res.removeHeader('ETag');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Content-Length', Buffer.byteLength(body));
          end(body);
        },
      );
      return res;
    }) as Response['end'];
    sessions.hydrate(id).then(() => {
      L(res).session = sessions.get(id);
      next();
    }, next);
  });

  const setCookie = (res: Response, name: string, value: string, maxAge?: number) =>
    res.append('Set-Cookie', cookie.serialize(name, value, { httpOnly: true, secure: cfg.secureCookies, sameSite: 'lax', path: '/', maxAge }));
  const clearCookie = (res: Response, name: string) => setCookie(res, name, '', 0);

  const wrap =
    (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
    (req, res, next) => {
      fn(req, res).catch(next);
    };

  const record = (res: Response, operation: string, outcome: Outcome, metadata: Record<string, unknown> = {}, oid?: string) =>
    audit.record({ oid: oid || L(res).session?.oid || 'anonymous', operation, outcome, correlationId: L(res).cid, metadata });

  const notify = (to: string, subject: string, body: string) => {
    if (!to || !mailer.configured) return;
    mailer.send(to, subject, `${body}\n\nIf this was not you, contact ${cfg.content.support.label}: ${cfg.content.support.url}`).catch((e) => report(e, 'mail'));
  };

  // ---------- guards ----------

  const limiter = (max: number, windowMinutes: number) =>
    rateLimit({
      windowMs: windowMinutes * 60000,
      limit: max,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req, res) => L(res).session?.oid || req.ip || 'unknown',
      handler: (_req, res) => {
        res.status(429).json({ error: 'too_many_requests', message: 'Too many requests. Please wait a few minutes and try again.', correlationId: L(res).cid });
      },
    });
  const generalLimit = limiter(limits.general, 5);
  const sensitiveLimit = limiter(limits.sensitive, 10);

  const allowedOrigins = new Set([cfg.baseUrl, ...(cfg.production || cfg.hosted ? [] : ['http://localhost:5198'])]);

  /** Cross-site request forgery: state-changing calls need the session's token and, when sent, a matching Origin. */
  const csrf: RequestHandler = (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.has(origin)) return next(forbidden('bad_origin', 'This request did not come from the portal.'));
    const s = L(res).session;
    const sent = req.headers['x-csrf-token'];
    if (!s || typeof sent !== 'string' || !safeEqual(sent, s.csrf)) return next(forbidden('csrf', 'Your session could not be confirmed. Refresh the page and try again.'));
    next();
  };

  const requireSession: RequestHandler = (_req, res, next) => {
    if (!L(res).session) return next(new HttpError(401, 'not_signed_in', 'Please sign in.'));
    next();
  };

  /** Loads the account and its persona from the directory on every call. Nothing about permissions is cached in the browser or the session. */
  const loadUser = async (res: Response) => {
    const s = L(res).session!;
    try {
      const user = await directory.getUser(s.oid);
      if (!user.accountEnabled) throw new DirectoryError('not_found', 'disabled');
      L(res).user = user;
      L(res).persona = resolvePersona(cfg, user.personaRaw);
      return user;
    } catch (e) {
      if (e instanceof DirectoryError && e.kind === 'not_found') {
        sessions.destroy(s.id);
        throw new HttpError(401, 'not_signed_in', 'This account is no longer available. Please sign in again.');
      }
      throw e;
    }
  };

  const permit = (perm: Permission, operation?: string): RequestHandler => (req, res, next) => {
    loadUser(res)
      .then(async () => {
        if (!L(res).persona!.def.permissions.includes(perm)) {
          if (operation) await record(res, operation, 'refused', { reason: 'persona', persona: L(res).persona!.key });
          throw forbidden('not_permitted', 'Your account type is not able to do this here.');
        }
        next();
      })
      .catch(next);
  };

  const isFresh = (s: Session) => {
    const recent = s.authAt > 0 && now() - s.authAt <= cfg.freshSeconds;
    const context = !cfg.stepUpContext || demo || s.acrs.includes(cfg.stepUpContext);
    return recent && context;
  };

  /** Sensitive operations need an authentication from the last 15 minutes (or less, if configured). Checked here, on the server. */
  const fresh =
    (operation: string): RequestHandler =>
    (_req, res, next) => {
      const s = L(res).session!;
      if (isFresh(s)) return next();
      record(res, operation, 'refused', { reason: 'reauthentication_required' })
        .then(() => {
          res.setHeader('WWW-Authenticate', 'Bearer error="insufficient_user_authentication"');
          next(new HttpError(401, 'fresh_auth_required', 'Please confirm it is you before making this change.', { maxAgeSeconds: cfg.freshSeconds }));
        })
        .catch(next);
    };

  const feature = (on: boolean): RequestHandler => (_req, _res, next) =>
    on ? next() : next(unavailable('not_available', 'This is not available for your account yet.'));

  // ---------- sign-in ----------

  const establish = (res: Response, s: Session) => setCookie(res, sidName, s.id);

  app.get(
    '/auth/login',
    sensitiveLimit,
    wrap(async (req, res) => {
      const returnTo = safeReturnTo(req.query.return);
      if (!oidc) return res.redirect('/');
      const { url, binding } = await oidc.begin('login', returnTo);
      setCookie(res, txName, binding, 600);
      res.redirect(url);
    }),
  );

  app.get(
    '/auth/stepup',
    sensitiveLimit,
    wrap(async (req, res) => {
      const s = L(res).session;
      const returnTo = safeReturnTo(req.query.return);
      if (!s) return res.redirect('/');
      if (!oidc) return res.redirect(returnTo);
      const { url, binding } = await oidc.begin('stepup', returnTo, { oid: s.oid, sessionId: s.id, loginHint: s.email });
      setCookie(res, txName, binding, 600);
      res.redirect(url);
    }),
  );

  app.get(
    '/auth/callback',
    sensitiveLimit,
    wrap(async (req, res) => {
      if (!oidc) return res.redirect('/');
      const binding = (req as Request & { tx?: string }).tx;
      clearCookie(res, txName);
      let result;
      try {
        result = await oidc.complete(req.query as Record<string, unknown>, binding);
      } catch (e) {
        const code = e instanceof HttpError ? e.code : 'signin_failed';
        const back = e instanceof HttpError && typeof e.extra.returnTo === 'string' && L(res).session ? e.extra.returnTo : '/';
        report(e, 'auth.callback');
        return res.redirect(`${back}${back.includes('?') ? '&' : '?'}signin=${encodeURIComponent(code)}`);
      }
      const { tx, identity } = result;

      if (tx.purpose === 'stepup') {
        const s = L(res).session;
        if (!s || s.id !== tx.sessionId || s.oid !== tx.oid || identity.oid !== s.oid) {
          // A different account answered the step-up. Never merge the two: end the session.
          if (s) sessions.destroy(s.id);
          clearCookie(res, sidName);
          await record(res, 'session.stepup', 'refused', { reason: 'account_mismatch' }, tx.oid);
          return res.redirect('/?signin=account_mismatch');
        }
        s.authAt = identity.authAt;
        s.acrs = identity.acrs;
        establish(res, sessions.rotate(s));
        await record(res, 'session.stepup', 'success', {}, s.oid);
        return res.redirect(tx.returnTo);
      }

      const old = L(res).session;
      if (old) sessions.destroy(old.id);
      const s = sessions.create(identity);
      establish(res, s);
      await record(res, 'session.signin', 'success', {}, s.oid);
      res.redirect(tx.returnTo);
    }),
  );

  app.post(
    '/auth/logout',
    express.json({ limit: '1kb' }),
    csrf,
    wrap(async (_req, res) => {
      const s = L(res).session!;
      sessions.destroy(s.id);
      clearCookie(res, sidName);
      await record(res, 'session.signout', 'success', {}, s.oid);
      res.json({ redirect: oidc ? await oidc.signOutUrl() : '/' });
    }),
  );

  if (demo) {
    // Demonstration sign-in. These routes do not exist in entra mode.
    const mock = directory instanceof MockDirectory ? directory : null;
    app.post(
      '/auth/demo/login',
      sensitiveLimit,
      express.json({ limit: '1kb' }),
      wrap(async (req, res) => {
        const origin = req.headers.origin;
        if (origin && !allowedOrigins.has(origin)) throw forbidden('bad_origin', 'This request did not come from the portal.');
        const oid = z.object({ oid: z.string() }).parse(req.body).oid;
        const person = DEMO_PEOPLE.find((p) => p.oid === oid);
        if (!person || !mock) throw badRequest('unknown_person', 'Choose one of the sample customers.');
        const old = L(res).session;
        if (old) sessions.destroy(old.id);
        const s = sessions.create({ oid, name: person.name, email: mock.emailFor(oid), authAt: now(), acrs: [] });
        establish(res, s);
        await record(res, 'session.signin', 'success', { demonstration: true }, oid);
        res.json({ ok: true });
      }),
    );
    app.post(
      '/auth/demo/stepup',
      sensitiveLimit,
      express.json({ limit: '1kb' }),
      requireSession,
      csrf,
      wrap(async (_req, res) => {
        const s = L(res).session!;
        s.authAt = now();
        establish(res, sessions.rotate(s));
        await record(res, 'session.stepup', 'success', { demonstration: true });
        res.json({ ok: true });
      }),
    );
  }

  // ---------- API ----------

  const api = express.Router();
  api.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  api.use(generalLimit);
  api.use(express.json({ limit: '16kb' }));

  api.get(
    '/session',
    wrap(async (_req, res) => {
      const s = L(res).session;
      const shared = {
        mode: cfg.mode,
        content: { support: cfg.content.support, privacyLinks: cfg.content.privacyLinks, faq: cfg.content.faq },
        freshWindowSeconds: cfg.freshSeconds,
      };
      if (!s) return res.json({ authenticated: false, ...shared, demoPeople: demo ? DEMO_PEOPLE : undefined });
      res.json({
        authenticated: true,
        ...shared,
        csrfToken: s.csrf,
        user: { name: s.name, email: s.email },
        fresh: { isFresh: isFresh(s), expiresAt: isFresh(s) ? (s.authAt + cfg.freshSeconds) * 1000 : null },
      });
    }),
  );

  api.use(requireSession, csrf);

  api.get(
    '/me',
    permit('profile.read'),
    wrap(async (_req, res) => {
      const user = L(res).user!;
      const persona = L(res).persona!;
      const [governed, lastSignIn] = await Promise.all([directory.getGoverned(user.id), directory.getLastSignIn(user.id)]);
      // Keep the name and address in the session current for the header and for notifications.
      L(res).session!.name = user.profile.displayName || L(res).session!.name;
      L(res).session!.email = user.email || L(res).session!.email;
      res.json({
        objectId: user.id,
        email: user.email,
        accountStatus: user.accountEnabled ? 'Active' : 'Disabled',
        createdAt: user.createdAt,
        lastSignIn,
        profile: user.profile,
        editable: persona.def.permissions.includes('profile.write') ? cfg.editable : [],
        governed: {
          persona: { key: persona.key, label: persona.def.label, description: persona.def.description, directoryValue: user.personaRaw },
          organisationId: user.organisationId,
          lifecycleState: user.lifecycleState,
          ...governed,
        },
        permissions: persona.def.permissions,
      });
    }),
  );

  api.patch(
    '/me/profile',
    permit('profile.write', 'profile.update'),
    wrap(async (req, res) => {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('invalid', 'Nothing to update.');
      const keys = Object.keys(body);
      const refused = keys.filter((k) => !(cfg.editable as string[]).includes(k));
      if (refused.length) {
        await record(res, 'profile.update', 'refused', { reason: 'attribute_not_editable', attributes: refused });
        throw forbidden('attribute_not_editable', 'Some of these details cannot be changed here.', { attributes: refused.map((k) => k.slice(0, 60)).slice(0, 25) });
      }
      if (!keys.length) throw badRequest('invalid', 'Nothing to update.');
      const schema = z.object(Object.fromEntries(keys.map((k) => [k, PROFILE_RULES[k as EditableAttribute]]))).strict();
      const parsed = schema.safeParse(body);
      if (!parsed.success) {
        const fields = Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message]));
        throw badRequest('invalid', 'Please check the highlighted details.', { fields });
      }
      const current = L(res).user!.profile;
      const changed = keys.filter((k) => parsed.data[k] !== current[k as EditableAttribute]);
      if (changed.length) {
        const patch = Object.fromEntries(changed.map((k) => [k, parsed.data[k]]));
        try {
          await directory.updateProfile(L(res).session!.oid, patch);
        } catch (e) {
          await record(res, 'profile.update', 'failure', { attributes: changed });
          throw e;
        }
        await record(res, 'profile.update', 'success', { attributes: changed });
      }
      res.json({ ok: true, changed });
    }),
  );

  // ----- security and credentials -----

  api.get(
    '/security',
    permit('security.read'),
    wrap(async (_req, res) => {
      const methods = await directory.listMethods(L(res).session!.oid);
      const perms = L(res).persona!.def.permissions;
      const manage = perms.includes('security.manage');
      res.json({
        methods,
        password: { canReset: manage, via: cfg.passwordResetUrl ? 'page' : 'signin' },
        passkeys: {
          canRegister: manage && (demo || !!cfg.passkeyRegistrationUrl),
          canRemove: manage && cfg.features.passkeyRemove && methods.available,
        },
        recovery: { canUpdate: perms.includes('recovery.manage') && cfg.features.recoveryUpdate && methods.available },
        emailChange: { canChange: perms.includes('email.change') && cfg.features.emailChange && mailer.configured },
        freshWindowSeconds: cfg.freshSeconds,
      });
    }),
  );

  api.post(
    '/security/password-reset',
    sensitiveLimit,
    permit('security.manage', 'password.reset.request'),
    wrap(async (_req, res) => {
      await record(res, 'password.reset.request', 'success', { via: demo ? 'demonstration' : cfg.passwordResetUrl ? 'page' : 'signin' });
      notify(L(res).user!.email, 'A password change was started on your IHG account', 'A password change was started from the IHG Identity Hub.');
      if (demo) return res.json({ demo: true });
      res.json({ redirect: cfg.passwordResetUrl || cfg.authPath + '/stepup?return=' + encodeURIComponent('/security?password=returned') });
    }),
  );

  api.post(
    '/security/passkeys/register',
    sensitiveLimit,
    permit('security.manage', 'passkey.register.start'),
    fresh('passkey.register.start'),
    wrap(async (_req, res) => {
      if (demo && directory instanceof MockDirectory) {
        await directory.addDemoPasskey(L(res).session!.oid);
        await record(res, 'passkey.register.start', 'success', { demonstration: true });
        return res.json({ demo: true });
      }
      if (!cfg.passkeyRegistrationUrl) throw unavailable('not_available', 'Adding a passkey from this portal is not available yet.');
      await record(res, 'passkey.register.start', 'success', {});
      res.json({ redirect: cfg.passkeyRegistrationUrl });
    }),
  );

  api.delete(
    '/security/passkeys/:id',
    sensitiveLimit,
    feature(cfg.features.passkeyRemove),
    permit('security.manage', 'passkey.remove'),
    fresh('passkey.remove'),
    wrap(async (req, res) => {
      const id = z.string().min(1).max(200).parse(req.params.id);
      try {
        await directory.removePasskey(L(res).session!.oid, id);
      } catch (e) {
        await record(res, 'passkey.remove', e instanceof DirectoryError && e.kind === 'not_found' ? 'refused' : 'failure', {});
        throw e;
      }
      await record(res, 'passkey.remove', 'success', {});
      notify(L(res).user!.email, 'A passkey was removed from your IHG account', 'A passkey was removed from your account in the IHG Identity Hub.');
      res.json({ ok: true });
    }),
  );

  api.put(
    '/security/recovery/phone',
    sensitiveLimit,
    feature(cfg.features.recoveryUpdate),
    permit('recovery.manage', 'recovery.phone.update'),
    fresh('recovery.phone.update'),
    wrap(async (req, res) => {
      const parsed = z.object({ phone: PHONE }).strict().safeParse(req.body);
      if (!parsed.success) throw badRequest('invalid', 'Enter the number with its country code, for example +1 4045550142.', { fields: { phone: parsed.error.issues[0]?.message } });
      try {
        await directory.setRecoveryPhone(L(res).session!.oid, parsed.data.phone);
      } catch (e) {
        await record(res, 'recovery.phone.update', 'failure', {});
        throw e;
      }
      await record(res, 'recovery.phone.update', 'success', {});
      notify(L(res).user!.email, 'Your IHG account recovery phone was changed', 'The recovery phone number on your account was changed in the IHG Identity Hub.');
      res.json({ ok: true });
    }),
  );

  api.delete(
    '/security/recovery/phone',
    sensitiveLimit,
    feature(cfg.features.recoveryUpdate),
    permit('recovery.manage', 'recovery.phone.remove'),
    fresh('recovery.phone.remove'),
    wrap(async (_req, res) => {
      try {
        await directory.removeRecoveryPhone(L(res).session!.oid);
      } catch (e) {
        await record(res, 'recovery.phone.remove', 'failure', {});
        throw e;
      }
      await record(res, 'recovery.phone.remove', 'success', {});
      notify(L(res).user!.email, 'Your IHG account recovery phone was removed', 'The recovery phone number on your account was removed in the IHG Identity Hub.');
      res.json({ ok: true });
    }),
  );

  // ----- email change: prove the new address first, then change it -----

  api.post(
    '/email-change/start',
    sensitiveLimit,
    feature(cfg.features.emailChange && mailer.configured),
    permit('email.change', 'email.change.request'),
    fresh('email.change.request'),
    wrap(async (req, res) => {
      const parsed = z.object({ email: z.string().trim().toLowerCase().email().max(254) }).strict().safeParse(req.body);
      if (!parsed.success) throw badRequest('invalid', 'Enter a valid email address.', { fields: { email: 'Enter a valid email address.' } });
      const s = L(res).session!;
      if (parsed.data.email === L(res).user!.email.toLowerCase()) throw badRequest('invalid', 'That is already your email address.', { fields: { email: 'That is already your email address.' } });
      const code = String(randomInt(0, 1000000)).padStart(6, '0');
      s.emailChange = { newEmail: parsed.data.email, codeHash: sha256(code + s.oid), expires: now() + 600, attempts: 0 };
      await mailer.send(parsed.data.email, 'Confirm your new IHG email address', `Your confirmation code is ${code}. It expires in 10 minutes.`);
      await record(res, 'email.change.request', 'success', {});
      res.json({ ok: true, expiresInSeconds: 600 });
    }),
  );

  api.post(
    '/email-change/confirm',
    sensitiveLimit,
    feature(cfg.features.emailChange && mailer.configured),
    permit('email.change', 'email.change.complete'),
    fresh('email.change.complete'),
    wrap(async (req, res) => {
      const s = L(res).session!;
      const pending = s.emailChange;
      const parsed = z.object({ code: z.string().regex(/^[0-9]{6}$/) }).strict().safeParse(req.body);
      if (!pending || pending.expires < now()) {
        delete s.emailChange;
        throw badRequest('code_expired', 'That code has expired. Please start again.');
      }
      pending.attempts++;
      if (!parsed.success || !safeEqual(sha256(parsed.data.code + s.oid), pending.codeHash)) {
        const left = 5 - pending.attempts;
        if (left <= 0) delete s.emailChange;
        await record(res, 'email.change.complete', 'refused', { reason: 'wrong_confirmation' });
        throw badRequest(left > 0 ? 'code_wrong' : 'code_expired', left > 0 ? 'That code is not right. Please check it and try again.' : 'Too many attempts. Please start again.');
      }
      const oldEmail = L(res).user!.email;
      try {
        await directory.changeEmail(s.oid, pending.newEmail);
      } catch (e) {
        delete s.emailChange;
        await record(res, 'email.change.complete', 'failure', { reason: e instanceof DirectoryError ? e.kind : 'error' });
        if (e instanceof DirectoryError && e.kind === 'conflict') throw new HttpError(409, 'email_unavailable', 'That email address cannot be used for this account.');
        throw e;
      }
      delete s.emailChange;
      s.email = pending.newEmail;
      await record(res, 'email.change.complete', 'success', {});
      notify(oldEmail, 'The email address on your IHG account was changed', 'The sign-in email address on your account was changed in the IHG Identity Hub.');
      res.json({ ok: true, email: pending.newEmail });
    }),
  );

  // ----- privacy and consent -----

  const retentionDays = cfg.content.retention.days;

  api.get(
    '/privacy',
    permit('privacy.read'),
    wrap(async (_req, res) => {
      const oid = L(res).session!.oid;
      const [apps, consents, deletion] = await Promise.all([directory.listApps(oid), directory.listConsents(oid), store.getDeletion(oid)]);
      const perms = L(res).persona!.def.permissions;
      res.json({
        apps,
        consents,
        canRevokeConsent: perms.includes('consent.manage') && cfg.features.consentRevoke,
        links: cfg.content.privacyLinks,
        retention: cfg.content.retention,
        deletion: {
          allowed: perms.includes('account.delete'),
          workflowReady: lifecycle.configured,
          simulated: lifecycle.simulated,
          request: deletion && deletion.status === 'scheduled' ? deletion : null,
        },
      });
    }),
  );

  api.delete(
    '/privacy/consents/:id',
    sensitiveLimit,
    feature(cfg.features.consentRevoke),
    permit('consent.manage', 'consent.revoke'),
    fresh('consent.revoke'),
    wrap(async (req, res) => {
      const id = z.string().min(1).max(200).parse(req.params.id);
      try {
        await directory.revokeConsent(L(res).session!.oid, id);
      } catch (e) {
        await record(res, 'consent.revoke', e instanceof DirectoryError && e.kind === 'not_found' ? 'refused' : 'failure', {});
        throw e;
      }
      await record(res, 'consent.revoke', 'success', {});
      res.json({ ok: true });
    }),
  );

  api.post(
    '/deletion',
    sensitiveLimit,
    permit('account.delete', 'deletion.request'),
    fresh('deletion.request'),
    wrap(async (req, res) => {
      const parsed = z.object({ confirm: z.literal('DELETE'), understood: z.literal(true) }).strict().safeParse(req.body);
      if (!parsed.success) throw badRequest('invalid', 'Please confirm that you understand, and type DELETE.');
      const s = L(res).session!;
      const existing = await store.getDeletion(s.oid);
      if (existing?.status === 'scheduled') throw new HttpError(409, 'already_requested', 'A deletion request is already in progress for this account.');
      if (!lifecycle.configured) {
        await record(res, 'deletion.request', 'failure', { reason: 'workflow_not_configured' });
        throw new HttpError(503, 'workflow_unavailable', 'Account deletion is not available right now. Please contact support.');
      }

      const requestedAt = new Date();
      const request: DeletionRequest = {
        id: randomUUID(),
        userObjectId: s.oid,
        status: 'scheduled',
        requestedAt: requestedAt.toISOString(),
        scheduledFor: new Date(requestedAt.getTime() + retentionDays * 86400000).toISOString(),
        retentionDays,
        workflowReference: '',
        sessionsRevoked: false,
      };

      // 1. Hand the request to the approved lifecycle workflow. If that fails, nothing else happens.
      try {
        const { reference } = await lifecycle.notify({
          action: 'deletion.requested',
          requestId: request.id,
          userObjectId: s.oid,
          requestedAt: request.requestedAt,
          scheduledDeletionDate: request.scheduledFor,
          retentionDays,
          correlationId: L(res).cid,
          applicationId: cfg.appId,
        });
        request.workflowReference = reference;
      } catch (e) {
        report(e, 'lifecycle');
        await store.putDeletion({ ...request, status: 'workflow_failed' });
        await record(res, 'deletion.request', 'failure', { reason: 'workflow_failed', requestId: request.id });
        throw new HttpError(502, 'workflow_unavailable', 'We could not start the deletion request. Nothing has changed on your account. Please try again later.');
      }
      await store.putDeletion(request);

      // 2. Sign the account out everywhere, when the policy says so.
      if (cfg.lifecycle.revokeSessions) {
        try {
          await directory.revokeSessions(s.oid);
          request.sessionsRevoked = true;
          await store.putDeletion(request);
        } catch (e) {
          report(e, 'revokeSessions');
        }
      }

      // 3. Record it. The account itself is removed later by the workflow, never by this portal.
      await record(res, 'deletion.request', 'success', {
        requestId: request.id,
        scheduledFor: request.scheduledFor,
        retentionDays,
        workflowReference: request.workflowReference,
        sessionsRevoked: request.sessionsRevoked,
        simulated: lifecycle.simulated,
      });
      notify(
        L(res).user!.email,
        'We received your request to delete your IHG account',
        `Your account is scheduled for deletion on ${request.scheduledFor.slice(0, 10)}. You can cancel before then by signing in to the IHG Identity Hub.`,
      );
      if (cfg.lifecycle.revokeSessions) {
        sessions.destroyForUser(s.oid);
        clearCookie(res, sidName);
      }
      res.status(201).json({ ok: true, request, signedOut: cfg.lifecycle.revokeSessions });
    }),
  );

  api.delete(
    '/deletion',
    sensitiveLimit,
    permit('account.delete', 'deletion.cancel'),
    fresh('deletion.cancel'),
    wrap(async (_req, res) => {
      const s = L(res).session!;
      const existing = await store.getDeletion(s.oid);
      if (!existing || existing.status !== 'scheduled') throw new HttpError(404, 'no_request', 'There is no deletion request to cancel.');
      try {
        await lifecycle.notify({
          action: 'deletion.cancelled',
          requestId: existing.id,
          userObjectId: s.oid,
          requestedAt: existing.requestedAt,
          scheduledDeletionDate: existing.scheduledFor,
          retentionDays: existing.retentionDays,
          correlationId: L(res).cid,
          applicationId: cfg.appId,
        });
      } catch (e) {
        report(e, 'lifecycle');
        await record(res, 'deletion.cancel', 'failure', { reason: 'workflow_failed', requestId: existing.id });
        throw new HttpError(502, 'workflow_unavailable', 'We could not cancel the request just now. Your account is still scheduled for deletion. Please try again or contact support.');
      }
      await store.putDeletion({ ...existing, status: 'cancelled', cancelledAt: new Date().toISOString() });
      await record(res, 'deletion.cancel', 'success', { requestId: existing.id });
      notify(L(res).user!.email, 'Your IHG account deletion request was cancelled', 'Your account is no longer scheduled for deletion.');
      res.json({ ok: true });
    }),
  );

  // ----- activity -----

  api.get(
    '/activity',
    permit('activity.read'),
    wrap(async (_req, res) => {
      const events = await store.listActivity(L(res).session!.oid, 100);
      res.json({
        events: events.map((e) => ({ id: e.id, timestamp: e.timestamp, operation: e.operation, outcome: e.outcome, reference: e.correlationId, details: e.metadata })),
      });
    }),
  );

  if (demo && mailer instanceof DemoMailer) {
    // Demonstration only: lets the page show the confirmation code that a real mailbox would receive.
    api.get(
      '/demo/mailbox',
      wrap(async (_req, res) => {
        const pending = L(res).session!.emailChange;
        const hit = pending ? mailer.outbox.find((m) => m.to === pending.newEmail) : undefined;
        res.json({ message: hit ? { subject: hit.subject, text: hit.text } : null });
      }),
    );
  }

  api.use((_req, _res, next) => next(new HttpError(404, 'not_found', 'Not found.')));
  app.use('/api', api);

  // ---------- the web app ----------

  const dist = path.join(ROOT, 'web', 'dist');
  if (existsSync(path.join(dist, 'index.html'))) {
    app.use(
      express.static(dist, {
        index: false,
        setHeaders: (res, file) => res.setHeader('Cache-Control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache'),
      }),
    );
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/auth/') || path.extname(req.path)) return next();
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(path.join(dist, 'index.html'));
    });
  }

  // ---------- errors ----------

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const cid = L(res).cid;
    if (err instanceof HttpError) {
      const { returnTo: _drop, idpError: _drop2, ...extra } = err.extra as Record<string, unknown>;
      return res.status(err.status).json({ error: err.code, message: err.message, correlationId: cid, ...extra });
    }
    if (err instanceof DirectoryError) {
      const map = {
        not_found: [404, 'not_found', 'That item is not on your account.'],
        conflict: [409, 'conflict', 'That change conflicts with another record.'],
        permission: [503, 'directory_permission', 'This is not available right now. Please try again later.'],
        unsupported: [409, 'not_supported', 'This is not supported for your account.'],
        error: [502, 'directory_error', 'We could not reach the account service. Please try again.'],
      } as const;
      const [status, code, message] = map[err.kind];
      if (err.kind === 'permission' || err.kind === 'error') report(err, 'directory');
      return res.status(status).json({ error: code, message, correlationId: cid });
    }
    if (err instanceof z.ZodError || (err as { type?: string })?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'invalid', message: 'The request was not understood.', correlationId: cid });
    }
    report(err, 'unhandled');
    res.status(500).json({ error: 'server_error', message: 'Something went wrong on our side. Please try again.', correlationId: cid });
  });

  return app;
}

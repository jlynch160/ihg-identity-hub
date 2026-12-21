import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { Config } from './config.js';
import { HttpError } from './errors.js';
import { now, token } from './session.js';

interface Metadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
}

export type Purpose = 'login' | 'stepup';

export interface Transaction {
  state: string;
  nonce: string;
  verifier: string;
  binding: string;
  purpose: Purpose;
  returnTo: string;
  /** For a step-up: the signed-in user the new authentication must belong to. */
  oid?: string;
  sessionId?: string;
  expires: number;
}

export interface Identity {
  oid: string;
  name: string;
  email: string;
  authAt: number;
  acrs: string[];
}

/** Where sign-in attempts in progress are kept. `take` must hand each one out at most once. */
export interface TransactionStore {
  put(tx: Transaction): Promise<void>;
  take(state: string): Promise<Transaction | undefined>;
}

/** Keeps sign-in attempts in this process. Suits one instance only. */
export class MemoryTransactions implements TransactionStore {
  private items = new Map<string, Transaction>();
  async put(tx: Transaction) {
    for (const [k, t] of this.items) if (t.expires < now()) this.items.delete(k);
    this.items.set(tx.state, tx);
  }
  async take(state: string) {
    const tx = this.items.get(state);
    if (tx) this.items.delete(state);
    return tx;
  }
}

export function safeReturnTo(v: unknown): string {
  const s = typeof v === 'string' ? v : '';
  return /^\/(?![/\\])[\w\-./?=&%#]*$/.test(s) ? s : '/';
}

/**
 * OpenID Connect authorization code flow with PKCE against Microsoft Entra External ID.
 * The back end is the client. The browser never receives a token.
 */
export class Oidc {
  private meta?: Metadata;
  private jwks?: ReturnType<typeof createRemoteJWKSet>;

  constructor(
    private cfg: Config,
    private assertion?: () => Promise<string>,
    private transactions: TransactionStore = new MemoryTransactions(),
  ) {}

  private get redirectUri() {
    return `${this.cfg.baseUrl}${this.cfg.authPath}/callback`;
  }

  async metadata(): Promise<Metadata> {
    if (this.meta) return this.meta;
    const res = await fetch(`${this.cfg.oidc.authority}/.well-known/openid-configuration`);
    if (!res.ok) throw new HttpError(502, 'idp_unavailable', 'The sign-in service could not be reached.');
    const m = (await res.json()) as Metadata;
    if (!m.issuer || !m.authorization_endpoint || !m.token_endpoint || !m.jwks_uri) {
      throw new HttpError(502, 'idp_unavailable', 'The sign-in service returned incomplete configuration.');
    }
    this.jwks = createRemoteJWKSet(new URL(m.jwks_uri));
    this.meta = m;
    return m;
  }

  async begin(purpose: Purpose, returnTo: string, opts: { oid?: string; sessionId?: string; loginHint?: string } = {}) {
    const m = await this.metadata();
    const tx: Transaction = {
      state: token(),
      nonce: token(),
      verifier: token(48),
      binding: token(),
      purpose,
      returnTo: safeReturnTo(returnTo),
      oid: opts.oid,
      sessionId: opts.sessionId,
      expires: now() + 600,
    };
    await this.transactions.put(tx);

    const q = new URLSearchParams({
      client_id: this.cfg.oidc.clientId,
      response_type: 'code',
      response_mode: 'query',
      redirect_uri: this.redirectUri,
      scope: this.cfg.oidc.scopes,
      state: tx.state,
      nonce: tx.nonce,
      code_challenge: createHash('sha256').update(tx.verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    if (opts.loginHint) q.set('login_hint', opts.loginHint);
    if (purpose === 'stepup') {
      // Force a new interactive authentication. The response is tied to this request by the nonce.
      q.set('prompt', 'login');
      q.set('max_age', '0');
      if (this.cfg.stepUpContext) {
        // Claims challenge for the authentication context defined under requirement 2.43.
        q.set('claims', JSON.stringify({ id_token: { acrs: { essential: true, value: this.cfg.stepUpContext } } }));
      }
    }
    return { url: `${m.authorization_endpoint}?${q}`, binding: tx.binding };
  }

  async complete(query: Record<string, unknown>, binding: string | undefined): Promise<{ tx: Transaction; identity: Identity }> {
    const state = typeof query.state === 'string' ? query.state : '';
    const tx = state ? await this.transactions.take(state) : undefined;
    if (!tx || tx.expires < now() || !binding || binding !== tx.binding) {
      throw new HttpError(400, 'signin_expired', 'That sign-in attempt has expired. Please try again.');
    }
    if (typeof query.error === 'string') {
      throw new HttpError(400, 'signin_cancelled', 'Sign-in was not completed.', { idpError: query.error.slice(0, 60), returnTo: tx.returnTo });
    }
    const code = typeof query.code === 'string' ? query.code : '';
    if (!code) throw new HttpError(400, 'signin_failed', 'Sign-in did not return a result.');

    const m = await this.metadata();
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: this.cfg.oidc.clientId,
      code,
      redirect_uri: this.redirectUri,
      code_verifier: tx.verifier,
    });
    if (this.assertion) {
      body.set('client_assertion_type', 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
      body.set('client_assertion', await this.assertion());
    } else {
      body.set('client_secret', this.cfg.oidc.clientSecret);
    }
    const res = await fetch(m.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
    const json = (await res.json().catch(() => ({}))) as { id_token?: string; error?: string };
    if (!res.ok || !json.id_token) {
      throw new HttpError(502, 'signin_failed', 'The sign-in service did not confirm your sign-in.', { idpError: String(json.error || res.status).slice(0, 60) });
    }

    let claims: JWTPayload;
    try {
      ({ payload: claims } = await jwtVerify(json.id_token, this.jwks!, {
        issuer: m.issuer,
        audience: this.cfg.oidc.clientId,
        clockTolerance: 60,
      }));
    } catch {
      throw new HttpError(401, 'signin_failed', 'The sign-in response could not be verified.');
    }
    if (claims.nonce !== tx.nonce) throw new HttpError(401, 'signin_failed', 'The sign-in response could not be verified.');

    const oid = typeof claims.oid === 'string' ? claims.oid : '';
    if (!/^[0-9a-f-]{36}$/i.test(oid)) throw new HttpError(401, 'signin_failed', 'The sign-in response did not identify an account.');

    const authTime = typeof claims.auth_time === 'number' ? claims.auth_time : undefined;
    const iat = typeof claims.iat === 'number' ? claims.iat : 0;
    // A normal sign-in can be satisfied silently by an old single sign-on session, so without an
    // auth_time claim its age is unknown and the session starts as "not fresh". A step-up forces a
    // new authentication, so the issue time of that response is a sound lower bound.
    const authAt = authTime ?? (tx.purpose === 'stepup' ? iat : 0);
    const acrs = Array.isArray(claims.acrs) ? claims.acrs.filter((x): x is string => typeof x === 'string') : typeof claims.acrs === 'string' ? [claims.acrs] : [];
    const email = [claims.email, claims.preferred_username].find((x): x is string => typeof x === 'string' && x.includes('@')) || '';

    return {
      tx,
      identity: { oid: oid.toLowerCase(), name: typeof claims.name === 'string' ? claims.name : '', email, authAt: Math.min(authAt, now()), acrs },
    };
  }

  async signOutUrl(): Promise<string> {
    const m = await this.metadata().catch(() => undefined);
    if (!m?.end_session_endpoint) return '/';
    const q = new URLSearchParams({ post_logout_redirect_uri: `${this.cfg.baseUrl}/`, client_id: this.cfg.oidc.clientId });
    return `${m.end_session_endpoint}?${q}`;
  }
}

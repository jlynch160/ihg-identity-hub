import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export interface PendingEmailChange {
  newEmail: string;
  codeHash: string;
  expires: number;
  attempts: number;
}

export interface Session {
  id: string;
  oid: string;
  name: string;
  email: string;
  createdAt: number;
  lastSeen: number;
  /** Epoch seconds of the last interactive authentication the back end could verify. 0 means unknown. */
  authAt: number;
  /** Authentication contexts (acrs claim) satisfied at the last authentication. */
  acrs: string[];
  csrf: string;
  emailChange?: PendingEmailChange;
}

export const token = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const now = () => Math.floor(Date.now() / 1000);
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Where sessions are kept when more than one copy of the back end is running.
 * Implementations must not store the session id in a form that can be read back.
 */
export interface SessionBackend {
  load(id: string): Promise<Session | undefined>;
  save(s: Session): Promise<void>;
  remove(id: string): Promise<void>;
  removeForUser(oid: string): Promise<void>;
  purge?(lastSeenBefore: number): Promise<void>;
}

/** "Last seen" moves on every request; it only counts as a change once a minute. */
const fingerprint = (s: Session) => JSON.stringify(s, (k, v) => (k === 'lastSeen' ? Math.floor(v / 60) : v));

/**
 * Server-side sessions. The browser only ever holds an opaque random id in an HttpOnly cookie.
 *
 * Without a backend, sessions live in this process only, which suits one instance.
 * With a backend, this process holds a working copy per request: `hydrate` reads the session
 * before the request is handled and `flush` writes every change back before the response is sent,
 * so any copy of the back end can serve the next request.
 */
export class SessionStore {
  private sessions = new Map<string, Session>();
  private saved = new Map<string, string>();
  private pending: (() => Promise<void>)[] = [];
  private draining: Promise<void> = Promise.resolve();

  constructor(
    private idleSeconds: number,
    private maxSeconds: number,
    private backend?: SessionBackend,
  ) {}

  /** True when sessions are shared between copies of the back end. */
  get shared(): boolean {
    return !!this.backend;
  }

  private queueSave(s: Session) {
    if (!this.backend) return;
    const backend = this.backend;
    this.pending.push(async () => {
      if (this.sessions.get(s.id) !== s) return; // ended or replaced since
      const mark = fingerprint(s);
      await backend.save(s);
      this.saved.set(s.id, mark);
    });
  }
  private queueRemove(id: string) {
    this.saved.delete(id);
    if (this.backend) {
      const backend = this.backend;
      this.pending.push(() => backend.remove(id));
    }
  }

  /** Reads one session from the shared store into this process. A session that is gone there is dropped here. */
  async hydrate(id: string | undefined): Promise<void> {
    if (!this.backend || !id) return;
    const s = await this.backend.load(id);
    if (s) {
      this.sessions.set(id, s);
      this.saved.set(id, fingerprint(s));
    } else {
      this.sessions.delete(id);
      this.saved.delete(id);
    }
  }

  /** Writes every change made since the last flush, including changes to `current`, to the shared store. */
  flush(current?: Session): Promise<void> {
    if (!this.backend) return Promise.resolve();
    if (current && this.sessions.get(current.id) === current && fingerprint(current) !== this.saved.get(current.id)) this.queueSave(current);
    const run = this.draining.then(async () => {
      const work = this.pending.splice(0);
      for (const w of work) await w();
    });
    this.draining = run.catch(() => undefined);
    return run;
  }

  create(data: Pick<Session, 'oid' | 'name' | 'email' | 'authAt' | 'acrs'>): Session {
    const t = now();
    const s: Session = { ...data, id: token(), csrf: token(), createdAt: t, lastSeen: t };
    this.sessions.set(s.id, s);
    this.queueSave(s);
    return s;
  }

  get(id: string | undefined): Session | undefined {
    if (!id) return undefined;
    const s = this.sessions.get(id);
    if (!s) return undefined;
    const t = now();
    if (t - s.lastSeen > this.idleSeconds || t - s.createdAt > this.maxSeconds) {
      this.sessions.delete(id);
      this.queueRemove(id);
      return undefined;
    }
    s.lastSeen = t;
    return s;
  }

  /** New id and CSRF token for the same session. Used after a step-up so the old id is worthless. */
  rotate(s: Session): Session {
    this.sessions.delete(s.id);
    this.queueRemove(s.id);
    s.id = token();
    s.csrf = token();
    this.sessions.set(s.id, s);
    this.queueSave(s);
    return s;
  }

  destroy(id: string): void {
    this.sessions.delete(id);
    this.queueRemove(id);
  }

  destroyForUser(oid: string): number {
    let n = 0;
    for (const [id, s] of this.sessions) {
      if (s.oid === oid) {
        this.sessions.delete(id);
        this.saved.delete(id);
        n++;
      }
    }
    if (this.backend) {
      const backend = this.backend;
      this.pending.push(() => backend.removeForUser(oid));
    }
    return n;
  }

  /** Demonstration snapshot: see server/src/functions.ts. */
  dump(): Session[] {
    return [...this.sessions.values()];
  }
  load(list: Session[]): void {
    this.sessions = new Map(list.map((s) => [s.id, s]));
  }

  sweep(): void {
    const t = now();
    for (const [id, s] of this.sessions) {
      if (t - s.lastSeen > this.idleSeconds || t - s.createdAt > this.maxSeconds) {
        this.sessions.delete(id);
        this.saved.delete(id);
      }
    }
    // The shared store is cleaned by age; a session past its absolute limit is refused when it is next presented.
    void this.backend?.purge?.(t - this.idleSeconds).catch(() => undefined);
  }
}

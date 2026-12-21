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
 * Server-side sessions. The browser only ever holds an opaque random id in an HttpOnly cookie.
 * This store keeps sessions in process memory. To run more than one instance, replace it with a
 * shared store behind the same four methods.
 */
export class SessionStore {
  private sessions = new Map<string, Session>();

  constructor(
    private idleSeconds: number,
    private maxSeconds: number,
  ) {}

  create(data: Pick<Session, 'oid' | 'name' | 'email' | 'authAt' | 'acrs'>): Session {
    const t = now();
    const s: Session = { ...data, id: token(), csrf: token(), createdAt: t, lastSeen: t };
    this.sessions.set(s.id, s);
    return s;
  }

  get(id: string | undefined): Session | undefined {
    if (!id) return undefined;
    const s = this.sessions.get(id);
    if (!s) return undefined;
    const t = now();
    if (t - s.lastSeen > this.idleSeconds || t - s.createdAt > this.maxSeconds) {
      this.sessions.delete(id);
      return undefined;
    }
    s.lastSeen = t;
    return s;
  }

  /** New id and CSRF token for the same session. Used after a step-up so the old id is worthless. */
  rotate(s: Session): Session {
    this.sessions.delete(s.id);
    s.id = token();
    s.csrf = token();
    this.sessions.set(s.id, s);
    return s;
  }

  destroy(id: string): void {
    this.sessions.delete(id);
  }

  destroyForUser(oid: string): number {
    let n = 0;
    for (const [id, s] of this.sessions) {
      if (s.oid === oid) {
        this.sessions.delete(id);
        n++;
      }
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
      if (t - s.lastSeen > this.idleSeconds || t - s.createdAt > this.maxSeconds) this.sessions.delete(id);
    }
  }
}

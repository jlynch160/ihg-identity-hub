/** Where the sign-in routes live. '/auth' on a single server; '/api/auth' when the back end runs as Static Web Apps functions. */
export const AUTH: string = (import.meta as unknown as { env: Record<string, string | undefined> }).env.VITE_AUTH_BASE || '/auth';

export interface Listing<T> {
  available: boolean;
  reason?: 'permission' | 'unsupported' | 'error';
  items: T[];
}

export interface SessionInfo {
  authenticated: boolean;
  mode: 'demo' | 'entra';
  csrfToken?: string;
  user?: { name: string; email: string };
  fresh?: { isFresh: boolean; expiresAt: number | null };
  freshWindowSeconds: number;
  demoPeople?: { oid: string; name: string; persona: string }[];
  content: {
    support: { label: string; url: string };
    privacyLinks: { label: string; url: string }[];
    faq: { q: string; a: string }[];
  };
}

export interface Me {
  objectId: string;
  email: string;
  accountStatus: string;
  createdAt: string | null;
  lastSignIn: string | null;
  profile: Record<string, string>;
  editable: string[];
  governed: {
    persona: { key: string; label: string; description: string; directoryValue: string };
    organisationId: string;
    lifecycleState: string;
    sponsors: Listing<string>;
    roles: Listing<string>;
    organizations: Listing<string>;
  };
  permissions: string[];
}

export interface Method {
  id: string;
  kind: 'password' | 'passkey' | 'phone' | 'email' | 'authenticator' | 'other';
  label: string;
  detail: string;
  createdAt: string | null;
}

export interface Security {
  methods: Listing<Method>;
  password: { canReset: boolean; via: 'page' | 'signin' };
  passkeys: { canRegister: boolean; canRemove: boolean };
  recovery: { canUpdate: boolean };
  emailChange: { canChange: boolean };
  freshWindowSeconds: number;
}

export interface DeletionRequest {
  id: string;
  status: string;
  requestedAt: string;
  scheduledFor: string;
  retentionDays: number;
  workflowReference: string;
}

export interface Privacy {
  apps: Listing<{ id: string; name: string; since: string | null }>;
  consents: Listing<{ id: string; appName: string; resourceName: string; scopes: string[] }>;
  canRevokeConsent: boolean;
  links: { label: string; url: string }[];
  retention: { days: number; confirmed: boolean; summary: string; points: string[] };
  deletion: { allowed: boolean; workflowReady: boolean; simulated: boolean; request: DeletionRequest | null };
}

export interface ActivityEvent {
  id: string;
  timestamp: string;
  operation: string;
  outcome: 'success' | 'failure' | 'refused';
  reference: string;
  details: Record<string, unknown>;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

let csrf = '';
export const setCsrf = (t: string) => {
  csrf = t;
};

export async function api<T>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (method !== 'GET') {
    headers['x-csrf-token'] = csrf;
    headers['content-type'] = 'application/json';
  }
  let res: Response;
  try {
    res = await fetch(url, { method, headers, credentials: 'same-origin', body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  } catch {
    throw new ApiError(0, 'network', 'We could not reach the service. Check your connection and try again.');
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(res.status, String(json.error || 'error'), String(json.message || 'Something went wrong. Please try again.'), json);
  return json as T;
}

const OPERATIONS: Record<string, string> = {
  'session.signin': 'Sign-in',
  'session.signout': 'Sign-out',
  'session.stepup': 'Identity confirmation',
  'profile.update': 'Profile update',
  'password.reset.request': 'Password change',
  'passkey.register.start': 'Passkey set-up',
  'passkey.remove': 'Passkey removal',
  'recovery.phone.update': 'Recovery phone change',
  'recovery.phone.remove': 'Recovery phone removal',
  'email.change.request': 'Email change request',
  'email.change.complete': 'Email address change',
  'consent.revoke': 'Consent withdrawal',
  'deletion.request': 'Account deletion request',
  'deletion.cancel': 'Account deletion cancellation',
};
export const operationLabel = (op: string) => OPERATIONS[op] || op;

export const when = (iso: string | null | undefined, style: 'full' | 'date' = 'full') => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(undefined, style === 'date' ? { dateStyle: 'long' } : { dateStyle: 'medium', timeStyle: 'short' }).format(d);
};

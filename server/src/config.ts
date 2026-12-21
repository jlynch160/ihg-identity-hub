import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * The full set of attributes this portal is ever allowed to write.
 * EDITABLE_ATTRIBUTES in the environment can narrow this list. It can never widen it.
 */
export const EDITABLE_CEILING = [
  'displayName',
  'givenName',
  'surname',
  'preferredLanguage',
  'mobilePhone',
  'streetAddress',
  'city',
  'state',
  'postalCode',
  'country',
] as const;
export type EditableAttribute = (typeof EDITABLE_CEILING)[number];

export const PERMISSIONS = [
  'profile.read',
  'profile.write',
  'security.read',
  'security.manage',
  'recovery.manage',
  'email.change',
  'privacy.read',
  'consent.manage',
  'activity.read',
  'account.delete',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export interface PersonaDef {
  label: string;
  description: string;
  match?: string[];
  permissions: Permission[];
}
export interface PersonaConfig {
  defaultPersona: string;
  unknownPersona: PersonaDef;
  personas: Record<string, PersonaDef>;
}
export interface ContentConfig {
  support: { label: string; url: string };
  privacyLinks: { label: string; url: string }[];
  retention: { days: number; confirmed: boolean; summary: string; points: string[] };
  faq: { q: string; a: string }[];
}

export interface Config {
  production: boolean;
  /** True when running as a hosted function (set by the Static Web Apps entry point). */
  hosted: boolean;
  mode: 'demo' | 'entra';
  port: number;
  baseUrl: string;
  secureCookies: boolean;
  /** Public path of the sign-in routes: '/auth', or '/api/auth' behind Static Web Apps. */
  authPath: string;
  appId: string;
  trustProxy: boolean;
  oidc: { authority: string; clientId: string; clientSecret: string; scopes: string };
  credentialMode: 'secret' | 'federated';
  managedIdentityClientId: string;
  graph: { tenantId: string; clientId: string; clientSecret: string };
  ext: { persona: string; organisationId: string; lifecycle: string };
  freshSeconds: number;
  stepUpContext: string;
  sessionIdleSeconds: number;
  sessionMaxSeconds: number;
  editable: EditableAttribute[];
  features: { passkeyRemove: boolean; recoveryUpdate: boolean; consentRevoke: boolean; emailChange: boolean };
  passkeyRegistrationUrl: string;
  passwordResetUrl: string;
  storage: { connectionString: string; endpoint: string };
  logs: { endpoint: string; ruleId: string; stream: string };
  appInsights: string;
  lifecycle: { url: string; secret: string; revokeSessions: boolean };
  mail: { connectionString: string; sender: string };
  personas: PersonaConfig;
  content: ContentConfig;
}

type Env = Record<string, string | undefined>;

const flag = (v: string | undefined, d: boolean) =>
  v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) ? n : d;
};

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(path.join(ROOT, 'config', file), 'utf8')) as T;
}

export function loadConfig(env: Env = process.env): Config {
  const production = env.NODE_ENV === 'production';
  const mode = (env.IDENTITY_MODE || env.HUB_MODE || 'demo').toLowerCase() === 'entra' ? 'entra' : 'demo';
  const port = num(env.PORT, 4198);
  const baseUrl = (env.PUBLIC_BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');

  const personas = readJson<PersonaConfig>(env.PERSONAS_FILE || 'personas.json');
  const content = readJson<ContentConfig>(env.CONTENT_FILE || 'content.json');

  for (const [key, def] of Object.entries({ ...personas.personas, _unknown: personas.unknownPersona })) {
    for (const p of def.permissions) {
      if (!(PERMISSIONS as readonly string[]).includes(p)) {
        throw new Error(`config/personas.json: persona "${key}" has an unknown permission "${p}".`);
      }
    }
  }

  const requested = (env.EDITABLE_ATTRIBUTES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const editable = (requested.length ? EDITABLE_CEILING.filter((a) => requested.includes(a)) : [...EDITABLE_CEILING]) as EditableAttribute[];

  const demo = mode === 'demo';
  const cfg: Config = {
    production,
    hosted: flag(env.HUB_HOSTED, false),
    mode,
    port,
    baseUrl,
    secureCookies: baseUrl.startsWith('https://'),
    authPath: '/' + (env.AUTH_PUBLIC_PATH || '/auth').replace(/^\/+|\/+$/g, ''),
    appId: env.APP_ID || 'ihg-identity-hub',
    trustProxy: flag(env.TRUST_PROXY, production),
    oidc: {
      authority: (env.OIDC_AUTHORITY || '').replace(/\/+$/, ''),
      clientId: env.OIDC_CLIENT_ID || '',
      clientSecret: env.OIDC_CLIENT_SECRET || '',
      scopes: env.OIDC_SCOPES || 'openid profile email',
    },
    credentialMode: (env.CREDENTIAL_MODE || 'secret').toLowerCase() === 'federated' ? 'federated' : 'secret',
    managedIdentityClientId: env.MANAGED_IDENTITY_CLIENT_ID || '',
    graph: {
      tenantId: env.GRAPH_TENANT_ID || '',
      clientId: env.GRAPH_CLIENT_ID || env.OIDC_CLIENT_ID || '',
      clientSecret: env.GRAPH_CLIENT_SECRET || env.OIDC_CLIENT_SECRET || '',
    },
    ext: {
      persona: env.EXT_PERSONA_ATTRIBUTE || '',
      organisationId: env.EXT_ORGANISATION_ID_ATTRIBUTE || '',
      lifecycle: env.EXT_LIFECYCLE_ATTRIBUTE || '',
    },
    // 2.42 and 2.43 set a ceiling of 15 minutes. Configuration can shorten it, never lengthen it.
    freshSeconds: Math.max(30, Math.min(900, num(env.FRESH_AUTH_SECONDS, 900))),
    stepUpContext: env.STEPUP_AUTH_CONTEXT || '',
    sessionIdleSeconds: num(env.SESSION_IDLE_MINUTES, 30) * 60,
    sessionMaxSeconds: num(env.SESSION_MAX_HOURS, 8) * 3600,
    editable,
    features: {
      // In entra mode these stay off until the tenant has been checked with "npm run probe".
      passkeyRemove: flag(env.FEATURE_PASSKEY_REMOVE, demo),
      recoveryUpdate: flag(env.FEATURE_RECOVERY_UPDATE, demo),
      consentRevoke: flag(env.FEATURE_CONSENT_REVOKE, demo),
      emailChange: flag(env.FEATURE_EMAIL_CHANGE, demo),
    },
    passkeyRegistrationUrl: env.PASSKEY_REGISTRATION_URL || '',
    passwordResetUrl: env.PASSWORD_RESET_URL || '',
    storage: { connectionString: env.STORAGE_CONNECTION_STRING || '', endpoint: env.STORAGE_TABLES_ENDPOINT || '' },
    logs: {
      endpoint: env.LOGS_INGESTION_ENDPOINT || '',
      ruleId: env.LOGS_DCR_IMMUTABLE_ID || '',
      stream: env.LOGS_STREAM_NAME || 'Custom-IdentityHubAudit_CL',
    },
    appInsights: env.APPLICATIONINSIGHTS_CONNECTION_STRING || '',
    lifecycle: {
      url: env.LIFECYCLE_WEBHOOK_URL || '',
      secret: env.LIFECYCLE_WEBHOOK_SECRET || '',
      revokeSessions: flag(env.REVOKE_SESSIONS_ON_DELETION, true),
    },
    mail: { connectionString: env.ACS_EMAIL_CONNECTION_STRING || '', sender: env.ACS_EMAIL_SENDER || '' },
    personas,
    content,
  };

  const problems: string[] = [];
  if (mode === 'demo' && production && !flag(env.ALLOW_DEMO_MODE_HOSTED, false)) {
    problems.push('IDENTITY_MODE is "demo" with NODE_ENV=production. Set IDENTITY_MODE=entra, or set ALLOW_DEMO_MODE_HOSTED=true to host the demonstration on purpose.');
  }
  if (mode === 'entra') {
    if (!cfg.oidc.authority) problems.push('OIDC_AUTHORITY is required, for example https://<name>.ciamlogin.com/<tenant-id>/v2.0');
    if (!cfg.oidc.clientId) problems.push('OIDC_CLIENT_ID is required.');
    if (!cfg.graph.tenantId) problems.push('GRAPH_TENANT_ID is required.');
    if (cfg.credentialMode === 'secret' && !cfg.oidc.clientSecret) problems.push('OIDC_CLIENT_SECRET is required when CREDENTIAL_MODE is "secret".');
    if (production && !cfg.secureCookies) problems.push('PUBLIC_BASE_URL must be https in production.');
    if (production && !cfg.storage.connectionString && !cfg.storage.endpoint) {
      problems.push('STORAGE_TABLES_ENDPOINT (or STORAGE_CONNECTION_STRING) is required in production so activity and deletion requests survive a restart.');
    }
  }
  if (problems.length) throw new Error('Configuration problems:\n - ' + problems.join('\n - '));
  return cfg;
}

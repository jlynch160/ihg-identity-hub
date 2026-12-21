import { Client } from '@microsoft/microsoft-graph-client';
import { TokenCredentialAuthenticationProvider } from '@microsoft/microsoft-graph-client/authProviders/azureTokenCredentials/index.js';
import type { TokenCredential } from '@azure/identity';
import { EDITABLE_CEILING, type Config } from '../config.js';
import {
  DirectoryError,
  listing,
  maskEmail,
  maskPhone,
  noListing,
  type AuthMethod,
  type ConnectedApp,
  type ConsentGrant,
  type Directory,
  type DirectoryUser,
  type Governed,
  type Listing,
  type Profile,
} from './types.js';

const MOBILE_PHONE_METHOD_ID = '3179e48a-750b-4051-897c-87b9720928f7';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface GraphError {
  statusCode?: number;
  code?: string;
}

function reasonOf(e: unknown): Listing<never>['reason'] {
  const s = (e as GraphError)?.statusCode;
  if (s === 401 || s === 403) return 'permission';
  if (s === 400 || s === 404 || s === 405 || s === 501) return 'unsupported';
  return 'error';
}

function toDirectoryError(e: unknown): DirectoryError {
  const s = (e as GraphError)?.statusCode;
  if (s === 404) return new DirectoryError('not_found', 'Not found in the directory.');
  if (s === 409) return new DirectoryError('conflict', 'The directory refused the change because it conflicts with another record.');
  if (s === 401 || s === 403) return new DirectoryError('permission', 'The portal is not permitted to do this in the directory.');
  if (s === 400 || s === 405 || s === 501) return new DirectoryError('unsupported', 'The directory does not support this for this account.');
  return new DirectoryError('error', 'The directory could not complete the request.');
}

/**
 * Microsoft Graph, called with the portal's own application identity.
 *
 * Application permissions are tenant-wide: nothing in Graph limits them to one customer. The only
 * thing that does is this class's contract: every method takes the object ID as its first argument,
 * and callers pass the object ID from the validated server-side session and nothing else.
 */
export class GraphDirectory implements Directory {
  private client: Client;
  private spNames = new Map<string, { name: string; roles: Map<string, string> }>();

  constructor(
    private cfg: Config,
    credential: TokenCredential,
  ) {
    this.client = Client.initWithMiddleware({
      authProvider: new TokenCredentialAuthenticationProvider(credential, { scopes: ['https://graph.microsoft.com/.default'] }),
    });
  }

  private user(oid: string): string {
    if (!GUID.test(oid)) throw new DirectoryError('not_found', 'Not found in the directory.');
    return `/users/${oid}`;
  }

  async getUser(oid: string): Promise<DirectoryUser> {
    const ext = [this.cfg.ext.persona, this.cfg.ext.organisationId, this.cfg.ext.lifecycle].filter(Boolean);
    const select = ['id', 'mail', 'identities', 'accountEnabled', 'createdDateTime', ...EDITABLE_CEILING, ...ext];
    let u: Record<string, unknown>;
    try {
      u = await this.client.api(this.user(oid)).select(select.join(',')).get();
    } catch (e) {
      throw e instanceof DirectoryError ? e : toDirectoryError(e);
    }
    const identities = Array.isArray(u.identities) ? (u.identities as { signInType?: string; issuerAssignedId?: string }[]) : [];
    const signInEmail = identities.find((i) => i.signInType === 'emailAddress')?.issuerAssignedId;
    const profile = Object.fromEntries(EDITABLE_CEILING.map((k) => [k, typeof u[k] === 'string' ? (u[k] as string) : ''])) as Profile;
    const str = (name: string) => (name && typeof u[name] === 'string' ? (u[name] as string) : '');
    return {
      id: String(u.id),
      email: signInEmail || (typeof u.mail === 'string' ? u.mail : ''),
      accountEnabled: u.accountEnabled !== false,
      createdAt: typeof u.createdDateTime === 'string' ? u.createdDateTime : null,
      profile,
      personaRaw: str(this.cfg.ext.persona),
      organisationId: str(this.cfg.ext.organisationId),
      lifecycleState: str(this.cfg.ext.lifecycle) || (u.accountEnabled === false ? 'Disabled' : 'Active'),
    };
  }

  private async tryList<T>(fn: () => Promise<T[]>): Promise<Listing<T>> {
    try {
      return listing(await fn());
    } catch (e) {
      return noListing(reasonOf(e));
    }
  }

  private async servicePrincipal(id: string) {
    const hit = this.spNames.get(id);
    if (hit) return hit;
    const sp = await this.client.api(`/servicePrincipals/${id}`).select('displayName,appRoles').get();
    const roles = new Map<string, string>();
    for (const r of (sp.appRoles as { id: string; displayName?: string; value?: string }[]) || []) roles.set(r.id, r.displayName || r.value || 'Role');
    const entry = { name: String(sp.displayName || 'Application'), roles };
    this.spNames.set(id, entry);
    return entry;
  }

  private async roleAssignments(oid: string) {
    const res = await this.client.api(`${this.user(oid)}/appRoleAssignments`).get();
    return (res.value || []) as { id: string; resourceId: string; resourceDisplayName?: string; appRoleId: string; createdDateTime?: string }[];
  }

  async getGoverned(oid: string): Promise<Governed> {
    const [sponsors, roles, organizations] = await Promise.all([
      this.tryList(async () => {
        const res = await this.client.api(`${this.user(oid)}/sponsors`).select('id,displayName').get();
        return ((res.value || []) as { displayName?: string }[]).map((s) => s.displayName || 'Sponsor');
      }),
      this.tryList(async () => {
        const out: string[] = [];
        for (const a of await this.roleAssignments(oid)) {
          if (a.appRoleId === '00000000-0000-0000-0000-000000000000') continue; // default access, not a role
          const sp = await this.servicePrincipal(a.resourceId);
          out.push(`${sp.roles.get(a.appRoleId) || 'Role'} (${sp.name})`);
        }
        return out;
      }),
      this.tryList(async () => {
        const res = await this.client.api(`${this.user(oid)}/memberOf`).select('id,displayName').get();
        return ((res.value || []) as { displayName?: string }[]).map((g) => g.displayName).filter((x): x is string => !!x);
      }),
    ]);
    return { sponsors, roles, organizations };
  }

  async getLastSignIn(oid: string): Promise<string | null> {
    try {
      const u = await this.client.api(this.user(oid)).select('signInActivity').get();
      return u?.signInActivity?.lastSuccessfulSignInDateTime || u?.signInActivity?.lastSignInDateTime || null;
    } catch {
      return null; // needs AuditLog.Read.All and a licence that includes sign-in activity
    }
  }

  async updateProfile(oid: string, patch: Partial<Profile>): Promise<void> {
    // Second line of defence: even if a caller passed something else, only ceiling attributes are sent.
    const body: Record<string, string | null> = {};
    for (const k of EDITABLE_CEILING) if (k in patch) body[k] = patch[k] === '' ? null : (patch[k] as string);
    if (!Object.keys(body).length) return;
    try {
      await this.client.api(this.user(oid)).patch(body);
    } catch (e) {
      throw toDirectoryError(e);
    }
  }

  async listMethods(oid: string): Promise<Listing<AuthMethod>> {
    return this.tryList(async () => {
      const res = await this.client.api(`${this.user(oid)}/authentication/methods`).get();
      return ((res.value || []) as Record<string, string>[]).map((m): AuthMethod => {
        const type = String(m['@odata.type'] || '').replace('#microsoft.graph.', '');
        const created = m.createdDateTime || null;
        switch (type) {
          case 'passwordAuthenticationMethod':
            return { id: m.id, kind: 'password', label: 'Password', detail: '', createdAt: created };
          case 'fido2AuthenticationMethod':
            return { id: m.id, kind: 'passkey', label: m.displayName || 'Passkey', detail: m.model || '', createdAt: created };
          case 'phoneAuthenticationMethod':
            return { id: m.id, kind: 'phone', label: m.phoneType === 'mobile' ? 'Mobile phone' : 'Phone', detail: maskPhone(m.phoneNumber || ''), createdAt: created };
          case 'emailAuthenticationMethod':
            return { id: m.id, kind: 'email', label: 'Email', detail: maskEmail(m.emailAddress || ''), createdAt: created };
          case 'microsoftAuthenticatorAuthenticationMethod':
          case 'softwareOathAuthenticationMethod':
            return { id: m.id, kind: 'authenticator', label: 'Authenticator app', detail: m.displayName || '', createdAt: created };
          default:
            return { id: m.id, kind: 'other', label: 'Other sign-in method', detail: '', createdAt: created };
        }
      });
    });
  }

  async removePasskey(oid: string, methodId: string): Promise<void> {
    const methods = await this.listMethods(oid);
    if (!methods.available) throw new DirectoryError('unsupported', 'Passkeys cannot be read for this account.');
    if (!methods.items.some((m) => m.kind === 'passkey' && m.id === methodId)) throw new DirectoryError('not_found', 'That passkey is not on this account.');
    try {
      await this.client.api(`${this.user(oid)}/authentication/fido2Methods/${encodeURIComponent(methodId)}`).delete();
    } catch (e) {
      throw toDirectoryError(e);
    }
  }

  async setRecoveryPhone(oid: string, phone: string): Promise<void> {
    const base = `${this.user(oid)}/authentication/phoneMethods`;
    try {
      const existing = await this.client.api(base).get();
      const hasMobile = ((existing.value || []) as { id: string }[]).some((p) => p.id === MOBILE_PHONE_METHOD_ID);
      const body = { phoneNumber: phone, phoneType: 'mobile' };
      if (hasMobile) await this.client.api(`${base}/${MOBILE_PHONE_METHOD_ID}`).patch(body);
      else await this.client.api(base).post(body);
    } catch (e) {
      throw toDirectoryError(e);
    }
  }

  async removeRecoveryPhone(oid: string): Promise<void> {
    try {
      await this.client.api(`${this.user(oid)}/authentication/phoneMethods/${MOBILE_PHONE_METHOD_ID}`).delete();
    } catch (e) {
      throw toDirectoryError(e);
    }
  }

  async listApps(oid: string): Promise<Listing<ConnectedApp>> {
    return this.tryList(async () => {
      const seen = new Map<string, ConnectedApp>();
      for (const a of await this.roleAssignments(oid)) {
        if (!seen.has(a.resourceId)) seen.set(a.resourceId, { id: a.resourceId, name: a.resourceDisplayName || 'Application', since: a.createdDateTime || null });
      }
      return [...seen.values()];
    });
  }

  private async grants(oid: string) {
    const res = await this.client.api(`${this.user(oid)}/oauth2PermissionGrants`).get();
    return (res.value || []) as { id: string; clientId: string; resourceId: string; scope?: string; principalId?: string; consentType?: string }[];
  }

  async listConsents(oid: string): Promise<Listing<ConsentGrant>> {
    return this.tryList(async () => {
      const out: ConsentGrant[] = [];
      for (const g of await this.grants(oid)) {
        const [app, resource] = await Promise.all([this.servicePrincipal(g.clientId), this.servicePrincipal(g.resourceId)]);
        out.push({ id: g.id, appName: app.name, resourceName: resource.name, scopes: (g.scope || '').split(' ').filter(Boolean) });
      }
      return out;
    });
  }

  async revokeConsent(oid: string, grantId: string): Promise<void> {
    // The grant must be one this user gave. Tenant-wide (admin) consent is never touched.
    let mine;
    try {
      mine = (await this.grants(oid)).find((g) => g.id === grantId);
    } catch (e) {
      throw toDirectoryError(e);
    }
    if (!mine || mine.consentType !== 'Principal' || (mine.principalId || '').toLowerCase() !== oid.toLowerCase()) {
      throw new DirectoryError('not_found', 'That consent is not on this account.');
    }
    try {
      await this.client.api(`/oauth2PermissionGrants/${encodeURIComponent(grantId)}`).delete();
    } catch (e) {
      throw toDirectoryError(e);
    }
  }

  async changeEmail(oid: string, newEmail: string): Promise<void> {
    try {
      const u = await this.client.api(this.user(oid)).select('identities').get();
      const identities = ((u.identities || []) as { signInType: string; issuer: string; issuerAssignedId: string }[]).map((i) =>
        i.signInType === 'emailAddress' ? { ...i, issuerAssignedId: newEmail } : i,
      );
      if (!identities.some((i) => i.signInType === 'emailAddress')) throw new DirectoryError('unsupported', 'This account does not sign in with an email address.');
      await this.client.api(this.user(oid)).patch({ identities, mail: newEmail });
    } catch (e) {
      if (e instanceof DirectoryError) throw e;
      const err = toDirectoryError(e);
      // Graph reports a duplicate sign-in name as a 400.
      throw (e as GraphError)?.statusCode === 400 ? new DirectoryError('conflict', err.message) : err;
    }
  }

  async revokeSessions(oid: string): Promise<void> {
    try {
      await this.client.api(`${this.user(oid)}/revokeSignInSessions`).post({});
    } catch (e) {
      throw toDirectoryError(e);
    }
  }
}

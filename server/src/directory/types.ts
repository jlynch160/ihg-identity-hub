import type { EditableAttribute } from '../config.js';

/** A list the directory may or may not be able to provide. Nothing is ever guessed when it cannot. */
export interface Listing<T> {
  available: boolean;
  /** Why it is unavailable: the app lacks a permission, the directory does not support it, or an error. */
  reason?: 'permission' | 'unsupported' | 'error';
  items: T[];
}

export const listing = <T>(items: T[]): Listing<T> => ({ available: true, items });
export const noListing = <T>(reason: Listing<T>['reason']): Listing<T> => ({ available: false, reason, items: [] });

export type Profile = Record<EditableAttribute, string>;

export interface DirectoryUser {
  id: string;
  email: string;
  accountEnabled: boolean;
  createdAt: string | null;
  profile: Profile;
  personaRaw: string;
  organisationId: string;
  lifecycleState: string;
}

export interface Governed {
  sponsors: Listing<string>;
  roles: Listing<string>;
  organizations: Listing<string>;
}

export type MethodKind = 'password' | 'passkey' | 'phone' | 'email' | 'authenticator' | 'other';

export interface AuthMethod {
  id: string;
  kind: MethodKind;
  label: string;
  /** Already masked where it holds a phone number or address. */
  detail: string;
  createdAt: string | null;
}

export interface ConnectedApp {
  id: string;
  name: string;
  since: string | null;
}

export interface ConsentGrant {
  id: string;
  appName: string;
  resourceName: string;
  scopes: string[];
}

export interface Directory {
  getUser(oid: string): Promise<DirectoryUser>;
  getGoverned(oid: string): Promise<Governed>;
  getLastSignIn(oid: string): Promise<string | null>;
  updateProfile(oid: string, patch: Partial<Profile>): Promise<void>;
  listMethods(oid: string): Promise<Listing<AuthMethod>>;
  removePasskey(oid: string, methodId: string): Promise<void>;
  setRecoveryPhone(oid: string, phone: string): Promise<void>;
  removeRecoveryPhone(oid: string): Promise<void>;
  listApps(oid: string): Promise<Listing<ConnectedApp>>;
  listConsents(oid: string): Promise<Listing<ConsentGrant>>;
  revokeConsent(oid: string, grantId: string): Promise<void>;
  changeEmail(oid: string, newEmail: string): Promise<void>;
  revokeSessions(oid: string): Promise<void>;
}

export class DirectoryError extends Error {
  constructor(
    public kind: 'not_found' | 'conflict' | 'permission' | 'unsupported' | 'error',
    message: string,
  ) {
    super(message);
  }
}

export function maskPhone(p: string): string {
  const digits = p.replace(/\D/g, '');
  if (digits.length < 4) return 'Hidden';
  const cc = p.trim().startsWith('+') ? p.trim().split(/\s/)[0] + ' ' : '';
  return `${cc}•••• ${digits.slice(-2)}`.trim();
}

export function maskEmail(e: string): string {
  const [user, domain] = e.split('@');
  if (!user || !domain) return 'Hidden';
  return `${user.slice(0, 1)}•••@${domain}`;
}

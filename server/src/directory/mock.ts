import { randomUUID } from 'node:crypto';
import { EDITABLE_CEILING } from '../config.js';
import {
  DirectoryError,
  listing,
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

interface Row {
  user: DirectoryUser;
  lastSignIn: string | null;
  sponsors: string[];
  roles: string[];
  organizations: string[];
  methods: AuthMethod[];
  phone: string;
  apps: ConnectedApp[];
  consents: ConsentGrant[];
  sessionsRevoked: number;
}

const daysAgo = (d: number, h = 0) => new Date(Date.now() - d * 86400000 - h * 3600000).toISOString();

function person(
  id: string,
  given: string,
  surname: string,
  email: string,
  persona: string,
  org: string,
  rest: Partial<Row> & { city: string; country: string; language?: string },
): Row {
  const profile = Object.fromEntries(EDITABLE_CEILING.map((k) => [k, ''])) as Profile;
  Object.assign(profile, { displayName: `${given} ${surname}`, givenName: given, surname, preferredLanguage: rest.language || 'en-US', city: rest.city, country: rest.country });
  return {
    user: { id, email, accountEnabled: true, createdAt: daysAgo(412), profile, personaRaw: persona, organisationId: org, lifecycleState: 'Active' },
    lastSignIn: daysAgo(0, 1),
    sponsors: [],
    roles: [],
    organizations: [],
    methods: [{ id: 'pw-' + id.slice(0, 4), kind: 'password', label: 'Password', detail: '', createdAt: daysAgo(190) }],
    phone: '',
    apps: [],
    consents: [],
    sessionsRevoked: 0,
    ...rest,
  };
}

export const DEMO_PEOPLE = [
  { oid: '11111111-1111-4111-8111-111111111111', name: 'Amelia Hart', persona: 'Customer' },
  { oid: '22222222-2222-4222-8222-222222222222', name: 'Rohan Mehta', persona: 'Partner' },
  { oid: '33333333-3333-4333-8333-333333333333', name: 'Claire Dubois', persona: 'Sponsor' },
  { oid: '44444444-4444-4444-8444-444444444444', name: 'Samuel Osei', persona: 'Organization Administrator' },
  { oid: '55555555-5555-4555-8555-555555555555', name: 'Noor Rahman', persona: 'Not in the configuration' },
];

function seed(): Map<string, Row> {
  const [a, r, c, s, n] = DEMO_PEOPLE.map((p) => p.oid);
  const rows = [
    person(a, 'Amelia', 'Hart', 'amelia.hart@example.com', 'customer', '', {
      city: 'Atlanta',
      country: 'United States',
      methods: [
        { id: 'pw-a', kind: 'password', label: 'Password', detail: '', createdAt: daysAgo(190) },
        { id: 'pk-a1', kind: 'passkey', label: 'iPhone 16', detail: 'iCloud Keychain', createdAt: daysAgo(64) },
        { id: 'ph-a', kind: 'phone', label: 'Mobile phone', detail: maskPhone('+1 4045550142'), createdAt: daysAgo(300) },
      ],
      phone: '+1 4045550142',
      apps: [
        { id: 'app-res', name: 'IHG Reservations', since: daysAgo(412) },
        { id: 'app-rewards', name: 'IHG One Rewards', since: daysAgo(380) },
      ],
      consents: [
        { id: 'grant-a1', appName: 'IHG One Rewards', resourceName: 'IHG Guest Profile', scopes: ['profile.read', 'stays.read'] },
        { id: 'grant-a2', appName: 'IHG Mobile App', resourceName: 'IHG Guest Profile', scopes: ['profile.read', 'offers.read'] },
      ],
    }),
    person(r, 'Rohan', 'Mehta', 'rohan.mehta@meridiantravel.example', 'partner', 'ORG-20417', {
      city: 'London',
      country: 'United Kingdom',
      language: 'en-GB',
      sponsors: ['Claire Dubois'],
      roles: ['Booking Agent (IHG Partner Portal)'],
      organizations: ['Meridian Travel Partners'],
      apps: [{ id: 'app-partner', name: 'IHG Partner Portal', since: daysAgo(210) }],
      consents: [{ id: 'grant-r1', appName: 'IHG Partner Portal', resourceName: 'IHG Partner Bookings', scopes: ['bookings.manage'] }],
    }),
    person(c, 'Claire', 'Dubois', 'claire.dubois@meridiantravel.example', 'sponsor', 'ORG-20417', {
      city: 'Paris',
      country: 'France',
      language: 'fr-FR',
      roles: ['Sponsor (IHG Partner Portal)'],
      organizations: ['Meridian Travel Partners'],
      methods: [
        { id: 'pw-c', kind: 'password', label: 'Password', detail: '', createdAt: daysAgo(90) },
        { id: 'pk-c1', kind: 'passkey', label: 'Windows Hello', detail: 'Surface Laptop', createdAt: daysAgo(31) },
      ],
      apps: [{ id: 'app-partner', name: 'IHG Partner Portal', since: daysAgo(500) }],
    }),
    person(s, 'Samuel', 'Osei', 'samuel.osei@harbourevents.example', 'orgAdmin', 'ORG-31880', {
      city: 'Accra',
      country: 'Ghana',
      language: 'en-GB',
      sponsors: ['IHG Partner Operations'],
      roles: ['Organization Administrator (IHG Partner Portal)', 'Billing Contact (IHG Meetings)'],
      organizations: ['Harbour Events Group'],
      apps: [
        { id: 'app-partner', name: 'IHG Partner Portal', since: daysAgo(330) },
        { id: 'app-meet', name: 'IHG Meetings', since: daysAgo(120) },
      ],
    }),
    person(n, 'Noor', 'Rahman', 'noor.rahman@example.com', 'franchise-owner', '', { city: 'Dubai', country: 'United Arab Emirates' }),
  ];
  return new Map(rows.map((row) => [row.user.id, row]));
}

/**
 * A stand-in directory for local runs and automated tests. It behaves like the real one, including
 * the "this is not yours" refusals, so the rest of the back end is exercised honestly.
 * It is only ever used when IDENTITY_MODE=demo.
 */
export class MockDirectory implements Directory {
  private rows = seed();
  /** When true, credential listings behave as if the directory does not expose them. */
  methodsUnsupported = false;

  /** Demonstration snapshot: see server/src/functions.ts. */
  dump(): unknown {
    return [...this.rows.entries()];
  }
  load(data: unknown): void {
    this.rows = new Map(data as [string, Row][]);
  }
  reset(): void {
    this.rows = seed();
  }

  private row(oid: string): Row {
    const r = this.rows.get(oid);
    if (!r) throw new DirectoryError('not_found', 'Not found in the directory.');
    return r;
  }

  emailFor(oid: string) {
    return this.row(oid).user.email;
  }
  sessionsRevoked(oid: string) {
    return this.row(oid).sessionsRevoked;
  }

  async getUser(oid: string): Promise<DirectoryUser> {
    return structuredClone(this.row(oid).user);
  }
  async getGoverned(oid: string): Promise<Governed> {
    const r = this.row(oid);
    return { sponsors: listing([...r.sponsors]), roles: listing([...r.roles]), organizations: listing([...r.organizations]) };
  }
  async getLastSignIn(oid: string) {
    return this.row(oid).lastSignIn;
  }
  async updateProfile(oid: string, patch: Partial<Profile>) {
    const r = this.row(oid);
    for (const k of EDITABLE_CEILING) if (k in patch) r.user.profile[k] = patch[k] ?? '';
  }
  async listMethods(oid: string): Promise<Listing<AuthMethod>> {
    if (this.methodsUnsupported) return noListing('unsupported');
    return listing(structuredClone(this.row(oid).methods));
  }
  async addDemoPasskey(oid: string) {
    this.row(oid).methods.push({ id: 'pk-' + randomUUID().slice(0, 8), kind: 'passkey', label: 'Demonstration passkey', detail: 'Added in the demonstration', createdAt: new Date().toISOString() });
  }
  async removePasskey(oid: string, methodId: string) {
    const r = this.row(oid);
    const i = r.methods.findIndex((m) => m.kind === 'passkey' && m.id === methodId);
    if (i < 0) throw new DirectoryError('not_found', 'That passkey is not on this account.');
    r.methods.splice(i, 1);
  }
  async setRecoveryPhone(oid: string, phone: string) {
    const r = this.row(oid);
    r.phone = phone;
    r.methods = r.methods.filter((m) => m.kind !== 'phone');
    r.methods.push({ id: 'ph-' + oid.slice(0, 4), kind: 'phone', label: 'Mobile phone', detail: maskPhone(phone), createdAt: new Date().toISOString() });
  }
  async removeRecoveryPhone(oid: string) {
    const r = this.row(oid);
    if (!r.methods.some((m) => m.kind === 'phone')) throw new DirectoryError('not_found', 'There is no recovery phone on this account.');
    r.phone = '';
    r.methods = r.methods.filter((m) => m.kind !== 'phone');
  }
  async listApps(oid: string) {
    return listing(structuredClone(this.row(oid).apps));
  }
  async listConsents(oid: string) {
    return listing(structuredClone(this.row(oid).consents));
  }
  async revokeConsent(oid: string, grantId: string) {
    const r = this.row(oid);
    const i = r.consents.findIndex((g) => g.id === grantId);
    if (i < 0) throw new DirectoryError('not_found', 'That consent is not on this account.');
    r.consents.splice(i, 1);
  }
  async changeEmail(oid: string, newEmail: string) {
    for (const [id, row] of this.rows) {
      if (id !== oid && row.user.email.toLowerCase() === newEmail.toLowerCase()) throw new DirectoryError('conflict', 'In use.');
    }
    this.row(oid).user.email = newEmail;
  }
  async revokeSessions(oid: string) {
    this.row(oid).sessionsRevoked++;
  }
}

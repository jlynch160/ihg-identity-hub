/**
 * Read-only check of what Microsoft Graph returns for one customer in the external tenant.
 * Run it before switching on FEATURE_* settings:  npm run probe -- <customer-object-id>
 * It changes nothing. It prints which lists are available and why not when they are not.
 */
import path from 'node:path';
import { ROOT, loadConfig } from '../server/src/config.js';
import { graphCredential } from '../server/src/credentials.js';
import { GraphDirectory } from '../server/src/directory/graph.js';

for (const file of ['.env.local', '.env']) {
  try {
    process.loadEnvFile(path.join(ROOT, file));
  } catch {
    // not present
  }
}

const oid = process.argv[2];
if (!oid) {
  console.error('Usage: npm run probe -- <customer-object-id>');
  process.exit(1);
}
const cfg = loadConfig({ ...process.env, IDENTITY_MODE: 'entra' });
const dir = new GraphDirectory(cfg, graphCredential(cfg));

const show = (name: string, l: { available: boolean; reason?: string; items: unknown[] }) =>
  console.log(`${name.padEnd(28)} ${l.available ? `available (${l.items.length})` : `NOT available: ${l.reason}`}`);

const user = await dir.getUser(oid);
console.log(`User found. Persona attribute: "${user.personaRaw || '(empty)'}"  organisationId: "${user.organisationId || '(empty)'}"  state: ${user.lifecycleState}`);
console.log(`Last sign-in:                ${(await dir.getLastSignIn(oid)) || 'not available (needs AuditLog.Read.All and a licence with sign-in activity)'}`);
const governed = await dir.getGoverned(oid);
show('Sponsors', governed.sponsors);
show('Assigned roles', governed.roles);
show('Organisation membership', governed.organizations);
const methods = await dir.listMethods(oid);
show('Authentication methods', methods);
if (methods.available) console.log('  kinds: ' + (methods.items.map((m) => m.kind).join(', ') || 'none'));
show('Linked applications', await dir.listApps(oid));
show('Consents', await dir.listConsents(oid));
console.log('\nSwitch on FEATURE_PASSKEY_REMOVE and FEATURE_RECOVERY_UPDATE only if "Authentication methods" is available,');
console.log('and FEATURE_CONSENT_REVOKE only if "Consents" is available. Then test each change with a test customer.');

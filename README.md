# IHG Identity Hub

*Your Identity. Your Security. Your Control.*

A customer account portal for IHG Identity Transformation POC requirement **2.42, Self-service profile and credential management**. External users (customers, partners, sponsors, organization administrators) sign in with Microsoft Entra External ID and manage their own profile, password, passkeys, recovery methods, consents and account deletion. Every change is checked on the server and written to an audit trail.

## Status in one paragraph

The whole application runs today in **demonstration mode** with five sample customers and a stand-in directory, and all 62 automated back-end tests pass, and 22 browser checks passed on version 1.0. The **Entra External ID and Microsoft Graph code is written but has never been run against a real tenant.** Sign-in and step-up were tested against a stand-in identity provider that follows the same protocol; the Graph calls were not exercised at all. Azure Table Storage, Log Analytics ingestion, Communication Services email and the lifecycle webhook are also written and untested, as is the shared session store against real Table Storage (it is tested against an in-memory table). A demonstration-mode copy is hosted on Azure Static Web Apps; tenant mode is not deployed anywhere.

## Try it

```
run-local.cmd
```

Then open http://localhost:4198 and choose a sample customer.

| Sample customer | Persona | Shows |
| --- | --- | --- |
| Amelia Hart | Customer | Everything, including a passkey, two consents and account deletion |
| Rohan Mehta | Partner | A sponsor, a role and an organisation; cannot delete the account |
| Claire Dubois | Sponsor | Cannot change email or delete the account |
| Samuel Osei | Organization Administrator | Two roles; suggestions for a passkey and a recovery phone |
| Noor Rahman | A persona value that is not configured | View only |

Sample data resets when the server restarts.

## What is in it

| Page | What the customer can do |
| --- | --- |
| Dashboard | Greeting, name, email, status, persona, organisation, last sign-in, seven quick actions, sign-in methods on record, recent activity |
| Manage My Profile | Edit name, language and contact details; see persona, organisationId, sponsor, roles, membership and lifecycle state read-only |
| Security & Password | Start a password change on the IHG sign-in page; change the sign-in email after proving the new address with a code |
| Passkeys & Authentication | See registered passkeys and all sign-in methods; add or remove a passkey where the tenant supports it |
| Recovery Methods | See recovery phone, email and authenticator (partly hidden); add, change or remove the recovery phone |
| Privacy & Consent | Linked applications, consents with a withdraw action, IHG privacy links, entry to account deletion |
| Account Activity | Every change and every refused attempt, with date, result and a reference |
| Account Deletion | Retention explanation, confirmation, request, scheduled date, cancel during the waiting period |
| Help & FAQ | Questions and answers, a help panel on every page, a configurable support link |

Light and dark modes, keyboard access, a skip link, labelled forms, announced notifications and layouts for phone, tablet and desktop are included. Accessibility has been built in but **not audited** against WCAG 2.2 AA with assistive technology.

## How it is built

```
Browser (React, TypeScript, Tailwind, Fluent icons)
   |  session cookie only: HttpOnly, SameSite=Lax, Secure on https
   v
Node.js back end (Express, TypeScript)  -- one App Service
   |-- Entra External ID: OpenID Connect, authorization code flow with PKCE
   |-- Microsoft Graph SDK: the portal's own app identity
   |-- Azure Table Storage: activity and deletion requests
   |-- Azure Monitor Logs Ingestion: audit events to Log Analytics
   |-- Application Insights: requests, dependencies, exceptions
   |-- Lifecycle webhook: hands deletion to the approved IHG workflow
   `-- Azure Communication Services Email: codes and security notices
```

The back end is the OpenID Connect client. **The browser never receives a token.** It holds an opaque session id, and every Graph call is made by the server.

The prompt allowed Azure Functions or App Service. This uses App Service, because a server-held session and the sign-in redirect flow are simpler and safer in one long-running process.

## Security controls and where they live

| Control | How | File |
| --- | --- | --- |
| Authorization code flow with PKCE, state, nonce | Hand-written client; ID token signature, issuer, audience and nonce verified | `server/src/oidc.ts` |
| Login CSRF | The callback must arrive in the browser that started the sign-in | `server/src/oidc.ts` |
| Object-ID authorization | No route accepts a user id. Every directory call uses the object ID from the server session | `server/src/app.ts`, `server/src/directory/graph.ts` |
| Attribute allowlist | A fixed ceiling of ten attributes. Configuration can narrow it, never widen it. Any other key is refused and audited | `server/src/config.ts`, `server/src/app.ts` |
| Persona rules | Persona is read from the directory on every request and mapped to permissions in `config/personas.json`. Hiding a button is never the control | `server/src/app.ts` |
| Fresh authentication | Sensitive routes need an authentication from the last 15 minutes, checked on the server. Configuration can shorten the window, not lengthen it | `server/src/app.ts` |
| Step-up | Forces a new sign-in (`prompt=login`, `max_age=0`) and, when `STEPUP_AUTH_CONTEXT` is set, sends the claims challenge for that authentication context and requires it in the response | `server/src/oidc.ts` |
| CSRF | Per-session token in a header, plus an Origin check | `server/src/app.ts` |
| Rate limiting | Per user or address; a tighter limit on sign-in and sensitive routes | `server/src/app.ts` |
| Headers | Content Security Policy, HSTS on https, no framing, no referrer, no-store on API responses | `server/src/app.ts` |
| Audit hygiene | Metadata is filtered: secret-looking keys, long or unusual strings and nested objects are dropped. Profile audits record attribute names, not values | `server/src/audit.ts` |
| Deletion | The portal never deletes or disables an account. It records a request, calls the workflow, revokes sessions and schedules by the retention period. If the workflow cannot be reached, nothing changes | `server/src/app.ts` |

### Managed identity and Graph

A managed identity belongs to the hosting tenant. External ID customers live in a separate external tenant, so a managed identity cannot call Graph there by itself. Two modes are provided:

- `CREDENTIAL_MODE=secret`: a client secret on the portal's app registration.
- `CREDENTIAL_MODE=federated`: no secret. The managed identity's token is exchanged through a federated identity credential on the app registration.

Either way, Graph application permissions are tenant-wide. Nothing in Graph limits them to one customer. The limit is the back end's rule that the object ID always comes from the validated session.

## What depends on the tenant

The portal does not assume the workforce credential APIs work for External ID customers. Each list is requested, and if Graph refuses, the page says the information is not available instead of showing a guess.

In entra mode these stay **off** until switched on:

| Setting | Enables | Check first |
| --- | --- | --- |
| `FEATURE_PASSKEY_REMOVE` | Removing a passkey through Graph | Authentication methods are readable |
| `FEATURE_RECOVERY_UPDATE` | Changing the recovery phone through Graph | Authentication methods are readable |
| `FEATURE_CONSENT_REVOKE` | Withdrawing a consent | Consents are readable |
| `FEATURE_EMAIL_CHANGE` | Changing the sign-in email | Email sending is configured |
| `PASSKEY_REGISTRATION_URL` | The "Add a passkey" button | A supported registration experience exists |

Run the read-only probe against a test customer to see what the tenant returns:

```
npm run probe -- <customer-object-id>
```

**Password change** sends the customer to the External ID sign-in page with a forced sign-in, where they use "Forgot password?". External ID has no separate password-change page to link to. If IHG has one, set `PASSWORD_RESET_URL`.

## Connecting a real tenant (not yet done)

1. In the external tenant, register a web application. Redirect URI: `<PUBLIC_BASE_URL>/auth/callback` (on Static Web Apps: `<PUBLIC_BASE_URL>/api/auth/callback`). Front-channel sign-out URL: `<PUBLIC_BASE_URL>/`.
2. Add the `auth_time` optional claim to the ID token. Without it a normal sign-in counts as "not fresh" and the customer is asked to confirm before the first sensitive change.
3. Grant Microsoft Graph **application** permissions and admin consent. Expected minimum:
   - `User.ReadWrite.All`: read the profile, write allowed attributes, change the sign-in email, revoke sessions
   - `UserAuthenticationMethod.Read.All`: list sign-in methods (`ReadWrite.All` only if removal or recovery updates are switched on)
   - `Application.Read.All`: application and role names
   - `GroupMember.Read.All`: organisation membership
   - `DelegatedPermissionGrant.Read.All`: consents (`ReadWrite.All` only if withdrawal is switched on)
   - `AuditLog.Read.All`: last sign-in (optional)
   
   Confirm this list with the probe. Remove anything the probe shows is not needed.
4. Copy `.env.example` to `.env.local`, set `IDENTITY_MODE=entra` and fill in the sign-in, Graph and attribute settings.
5. Set `STEPUP_AUTH_CONTEXT` to the context defined under requirement 2.43 for profile and credential changes (the build sheet suggests `c3`). Whether External ID returns the `acrs` claim in an ID token for this flow needs to be confirmed in the tenant.
6. Run `npm run probe`, switch on the features it supports, and test each one with a test customer.

## Hosting on Azure (not yet done)

1. App Service (Linux, Node 22), system-assigned managed identity, `NODE_ENV=production`, startup command `node server/dist/index.js`. Deploy the folder after `npm run build`.
2. Storage account: give the identity **Storage Table Data Contributor** and set `STORAGE_TABLES_ENDPOINT`.
3. Audit: `az deployment group create -g <rg> -f infra/audit.bicep -p workspaceName=<workspace> portalPrincipalId=<identity object id>` adds the `IdentityHubAudit_CL` table and a data collection rule to the existing workspace. Copy the three outputs into settings.
4. Set `APPLICATIONINSIGHTS_CONNECTION_STRING`.
5. Set `LIFECYCLE_WEBHOOK_URL` and `LIFECYCLE_WEBHOOK_SECRET`. Without them, account deletion is refused.
6. Set the Communication Services email settings for codes and notices.

### Running more than one copy

When `STORAGE_TABLES_ENDPOINT` or `STORAGE_CONNECTION_STRING` is set, sessions and sign-ins in progress are kept in the table `IdentityHubSessions`, so any copy of the back end can serve any request (`server/src/store/shared.ts`). Without storage they stay in process memory, which suits one instance only.

- Rows are keyed by the SHA-256 hash of the session id. The id itself is never written, so reading the table does not give anyone a usable session cookie.
- The table does hold each session's CSRF token and, for up to ten minutes, the PKCE verifier of a sign-in in progress. Restrict access to the storage account to the back end.
- If a session change cannot be stored, the request fails with 503 instead of reporting success.
- The rate limiter still counts per copy. With N copies a caller gets up to N times the limit. A shared rate-limit store is not built.

## Audit event

Each event goes to the activity store, to Log Analytics and to standard output.

| Field | Example |
| --- | --- |
| `TimeGenerated` | `2026-12-18T19:58:12.114Z` |
| `UserObjectId` | the customer's object ID |
| `Operation` | `profile.update`, `password.reset.request`, `passkey.remove`, `passkey.register.start`, `recovery.phone.update`, `recovery.phone.remove`, `email.change.request`, `email.change.complete`, `consent.revoke`, `deletion.request`, `deletion.cancel`, `session.signin`, `session.stepup`, `session.signout` |
| `Outcome` | `success`, `failure`, `refused` |
| `CorrelationId` | also returned to the browser in `x-correlation-id` |
| `ApplicationId` | `ihg-identity-hub` |
| `Metadata` | `{ "attributes": ["city"] }` |

If Log Analytics cannot be reached, events wait in memory and are retried every 30 seconds. They are lost if the process stops first; the copy in the activity store and on standard output remains.

## Lifecycle webhook

`POST` with JSON and an `x-ihg-signature: sha256=<HMAC of the body>` header:

```json
{
  "action": "deletion.requested",
  "requestId": "…",
  "userObjectId": "…",
  "requestedAt": "2026-12-18T19:58:12.114Z",
  "scheduledDeletionDate": "2027-01-17T19:58:12.114Z",
  "retentionDays": 30,
  "correlationId": "…",
  "applicationId": "ihg-identity-hub"
}
```

`action` is `deletion.requested` or `deletion.cancelled`. Any 2xx answer is accepted; an optional `reference` in the response is shown to the customer.

## Configuration files

- `config/personas.json`: personas, the directory values that map to each, and their permissions. The four personas and their permissions are **examples to be confirmed**, not IHG's inventory. An unrecognised persona value gets view-only access.
- `config/content.json`: support link, privacy links, retention wording, waiting period (30 days) and FAQ. **All placeholders** until IHG privacy and support owners confirm them.
- `.env.example`: every setting, with comments.

## Checks

```
npm test            62 back-end tests
npm run typecheck   server and web
```

The tests cover: governed attributes refused when sent straight to the API; persona limits enforced on the server; every sensitive route refusing after 15 minutes and working after step-up; another customer's passkey, consent and activity being out of reach; deletion calling the workflow, revoking sessions and deleting nothing; no codes, addresses or values in audit records; PKCE, state, nonce, audience and open-redirect handling in sign-in.

## Requirement 2.42 verification steps

| Build sheet check | Here |
| --- | --- |
| Edit a user-owned attribute; expect success | Profile page; test "updates allowed attributes" |
| Try to change persona through the API; expect refusal | 403 `attribute_not_editable`, audited as refused |
| Start an email change with an older session; expect a re-authentication prompt | 401 `fresh_auth_required`, then the "Confirm it's you" dialog |
| Query the audit store; expect an entry for every change | Account Activity page; `IdentityHubAudit_CL` once connected |

## Not included

- A real IHG tenant connection, a deployment, or IHG's confirmed personas, retention rules and support details.
- Passkey registration inside the portal. No Graph call is assumed for it; the button links to a registration experience when one is configured.
- Consent text or purposes beyond what Graph exposes (application, resource and scope names).
- A shared session store for more than one instance.
- Languages other than English in the interface.

## Hosted demonstration (Azure Static Web Apps)

The demonstration is hosted as a Static Web App: the pages are static files and the back end runs as the app's built-in API function.

- Build: `node scripts/build-swa.mjs`. It writes the pages to `swa/site` and one bundled function to `api`.
- A Static Web App only sends `/api/*` to its function, so the sign-in routes are served as `/api/auth/*` there (`AUTH_PUBLIC_PATH=/api/auth` on the server, `VITE_AUTH_BASE=/api/auth` in the page build).
- App settings in use: `PUBLIC_BASE_URL`, `TRUST_PROXY`, `AUTH_PUBLIC_PATH`, `HUB_STATE_CONNECTION`. Static Web Apps refuses the setting name `IDENTITY_MODE`; use `HUB_MODE` there instead.
- Azure can run several copies of the function, each with its own memory. In demonstration mode the sessions and sample data are kept in one blob (`hub-demo-state/state.json`) that every copy reads and writes. Delete that blob to reset the demonstration to its starting data.
- That blob is for invented sample people only. It is never used in tenant mode.

### Tenant mode on a Static Web App (code complete, not yet run in Azure)

The function refuses to start in tenant mode unless these are set as environment variables on the Static Web App:

| Setting | Value |
| --- | --- |
| `HUB_MODE` | `entra` (the name `IDENTITY_MODE` is refused by Static Web Apps) |
| `PUBLIC_BASE_URL` | The site address, https. Not taken from the request in tenant mode |
| `OIDC_AUTHORITY`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `GRAPH_TENANT_ID` | As in "Connecting a real tenant" |
| `CREDENTIAL_MODE` | `secret`. The built-in function has no managed identity, so `federated` is refused here |
| `STORAGE_CONNECTION_STRING` | A storage account for sessions, sign-ins in progress, activity and deletion requests |
| `LIFECYCLE_WEBHOOK_URL`, `LIFECYCLE_WEBHOOK_SECRET` | The approved lifecycle workflow. Without them deletion is refused |

Optional, as on App Service: the step-up, attribute, feature, audit and email settings in `.env.example`.

Limits of this hosting to weigh before using it for real customers:

- Secrets (client secret, storage connection string) are app settings, because there is no managed identity. App Service with `CREDENTIAL_MODE=federated` and `STORAGE_TABLES_ENDPOINT` avoids both.
- Whether Static Web Apps accepts every setting name above has not been checked. It refused `IDENTITY_MODE`.
- Rate limits count per copy of the function.

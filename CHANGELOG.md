# Changelog

## 1.0.0 (2026-12-20)

First version of the IHG Identity Hub, a customer self-service portal for POC Task 2.42 (Self-Service Profile and Credential Management).

### Added
- Dashboard, profile, security and password, passkeys, recovery methods, privacy and consent, account activity, account deletion and help pages, with light and dark modes and phone layouts.
- Back end (Node.js, TypeScript, Express) that holds the session, so the browser never receives a token. Sign-in uses OpenID Connect authorization code flow with PKCE.
- Server-side rules: attribute allowlist, object-ID authorization, fresh sign-in (15 minutes or less) for sensitive changes, persona permissions, CSRF protection and rate limiting.
- Audit events with sanitised details, an activity store, and optional delivery to Log Analytics.
- Account deletion as a request to a lifecycle workflow; the portal never deletes an account itself.
- Demonstration mode with five sample customers, and a tenant mode for Microsoft Entra External ID and Microsoft Graph.
- Azure Static Web Apps hosting: the back end runs as the app's API function, with a shared blob for demonstration sessions and sample data.
- 49 back-end tests, a read-only Graph capability probe, and a Bicep template for the audit table.

### Not yet verified
- Tenant mode has never been run against a real Entra External ID tenant or Microsoft Graph.
- Table Storage, Log Analytics ingestion, email sending, the lifecycle webhook and Application Insights are written and untested.
- Personas, the retention period and the support and privacy links are placeholders.

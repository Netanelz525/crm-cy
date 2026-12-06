# CRM CY for iPhone

The SwiftUI app in `ios/CRM` uses the existing CRM deployment, data and authorization. It does not contain a database connection string, API master token or Clerk secret. Minimum iOS version: 17.0. Bundle identifiers: `il.co.yeshivatcy.crm` and `il.co.yeshivatcy.crm.share`. App Group: `group.il.co.yeshivatcy.crm`.

## Main workflows

- Native bottom navigation to attendance, students, tasks and account.
- Google/Clerk authentication in `ASWebAuthenticationSession`, followed by a short-lived, one-time PKCE exchange into the app's WebKit session. The deployed web routes in this commit are required before first login.
- Existing attendance and student card pages, with mobile touch targets and visible attendance save results. Writes for a student are serialized; failed writes remain visible and have an explicit retry button. Attendance is not available offline; leaving the app before retrying a failed save can lose that local change.
- Native file downloads present the iOS share sheet.
- Share extension receives one file/image up to 10MB or plain text up to 100KB. The user selects printing, student association or a template, then opens CRM CY to complete the workflow. iOS share extensions do not automatically launch their containing app.
- Printing reuses the existing chunked upload, print plans, credit checks and permission checks. Student documents support PDF/PNG/JPEG/WEBP up to 3MB in this mobile endpoint (within Vercel's request limit). Shared text is inserted only into an explicitly selected template field. Existing field limits and template permissions still apply.
- Pending shares stay in the protected App Group until successful file upload, explicit removal, or cleanup on a later launch after 24 hours. A share does not itself upload or print anything. Shared text is retained until explicit removal; template generation can be retried.

## Build

Open `ios/CRM/CRM.xcodeproj`, select the `CRMCY` scheme and an iPhone simulator.

```sh
xcodebuild -project ios/CRM/CRM.xcodeproj -scheme CRMCY \
  -configuration Debug -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO build
```

For distribution, sign both the share extension and app with their App Group entitlements using the Apple Distribution certificate in the **nz** keychain before exporting. An unsigned archive exported directly can lose the App Group entitlement. Verify `com.apple.security.application-groups` in the signed entitlements of both bundles before upload. Explicitly set `signingCertificate` in ExportOptions; automatic archive signing otherwise selects Apple Development. No signing key is stored in the repository.

## Server security checks

`node --experimental-vm-modules --test tests/mobile-auth.test.mjs` exercises one-time redemption, expiry, verifier binding, foreign-origin rejection and Clerk ticket lifetime. Normal RBAC remains enforced by all data routes. Redeem tickets last 30 seconds, exchange codes two minutes. Code values are hashed in Postgres and deleted atomically when redeemed. No auth verifier is put into a URL or persisted on the device.

## Device acceptance before inviting testers

1. Complete Google authentication and verify that attendance and student access match the website.
2. Change attendance, confirm Saved, then verify the same record in a second client. Interrupt connectivity and check Failed/Retry without losing the visible edit.
3. Open a student card and return using the native back control/gesture.
4. Share a PDF or image from Files; open CRM, select a student, and confirm the document is in the intended card.
5. Share a file for printing; verify copies/plan, confirm once, and check the existing print queue. Use an explicitly chosen test document.
6. Share Hebrew multiline text; choose a template and destination field, preview the populated field, then generate/download a test PDF.
7. Exercise download/share, cancellation, expired login, app termination and pending share cleanup.

Actual production printing, student document uploads and template output are not performed by automated tests.

## Official domain and identity rollout (2026-12-06)

Both the app and share extension use `CRMServiceConfiguration.baseURL`:
`https://crm.internationalaaeinc.org`. Authentication, ticket redemption, student
association and background uploads must stay on this origin. Existing HTTPS GET
links from `crm-cy-nu.vercel.app` are mapped into the new origin inside the app,
preserving their path, query and fragment. Credentials and sessions are not copied
between WebKit origins; an existing installation may need to sign in once again.
Queued share files and their owner IDs remain in the same protected App Group.

The native navigation policy supports the existing CRM development Clerk hosts
and the new `clerk.crm.internationalaaeinc.org` and
`accounts.crm.internationalaaeinc.org` hosts. Other Clerk applications are not
trusted as the CRM's login provider. The PKCE flow and one-time ticket validation
are unchanged. Build 8 contains the domain change.

A separate Clerk production instance has been created for the official domain.
DNS and mail records have been configured; do not switch the active Vercel Clerk
keys merely because DNS is verified. The current CRM still uses its existing
instance and accounts until all cutover checks below pass:

1. Configure production Google OAuth credentials and Apple Services ID/key and
   exact provider callback URLs obtained from Clerk. The development instance's
   shared credentials are not production credentials.
2. Inventory all existing users (56 at preparation time), disabled/banned state,
   verified identifiers, providers and metadata. Export sensitive migration data
   to protected local storage, never the repository.
3. Build an explicit old Clerk ID → new Clerk ID mapping. The CRM stores Clerk
   IDs in `app_users`, agent bindings and attendance/payment/audit records.
   Preserve those relationships and role/access state transactionally; never
   assume matching email alone grants an existing user's privileges.
4. Reconcile counts and permissions, reject duplicate/ambiguous identities,
   back up the affected database tables, and test an administrator and ordinary
   account on the new instance before changing production keys.
5. Cut over Google/Apple, host URL configuration and server keys together.
   Reauthenticate native sessions and revoke/reissue share credentials as needed.
   Verify web login, native PKCE redemption, share-session issuance and queued
   uploads. Keep a tested rollback to the current deployment and original keys.

The existing Vercel hostname also serves installed app versions, public-call
links, webhook clients and scheduled requests. Keep it working during the native
rollout; a Clerk production-only domain change needs a deliberate compatibility
plan for those clients before cutover.

### Preserving application IDs during import

The official Clerk importer places each source Clerk ID in the destination
user's server-controlled `externalId`. The application-side migration support
uses that ID only when `CLERK_MIGRATION_LEGACY_IDS=1`; keep this flag absent until
an import has been reconciled. New accounts continue to use their own Clerk ID.
Email and client-editable metadata never select the previous application ID.
This preserves the keys used by roles, student links, credits and agent bindings
without rewriting those tables.

Mobile share credentials separately retain the authenticated Clerk ID and the
application ID. A source session is checked against its actual Clerk user, while
queued jobs and permissions continue to use the application ID. Existing share
credentials with no `auth_user_id` still validate against their original owner.

The initial inventory found 13 Apple-only accounts, six using Apple's private
relay email domain. Those accounts require a verified account-linking/recovery
path before replacing Clerk's shared development Apple credentials. Do not infer
that the same human owns a new relay address or merge accounts by name.

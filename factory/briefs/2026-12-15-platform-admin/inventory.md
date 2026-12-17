# Platform admin: what exists today (inventory, 2026-12-15, main 70b3d42)
Read-only inventory by a Sonnet agent, condensed. Paths are repo-relative.

## Screens (all in `components/admin/admin-frame.tsx`: top bar, links Businesses, Provider keys, Security, Sign out; no layout, error, loading or not-found file under `src/app/admin`)
- `/admin`: "New business"; operations metrics; billing block (refunds waiting, undelivered alerts, job heartbeats for billing and Stripe reconcile; "Alerts waiting" links to a business); paused text senders (see only); table Business, Status (Setting up, Active, Suspended), Created, Active people, Open invitations, Calls answered 7 days. No search, filter, sort or paging.
- `/admin/tenants/new`: name, short name (cannot change later), time zone, first owner email. Creates the business and invites the owner.
- `/admin/tenants/[id]`: facts; notices; RefundCard (per business); link Pilot review; ConnectAgent (Connect, Change number, Repair; no Disconnect); TenantControls (Activate, Suspend, Resume, each with a confirm; first owner invite and withdraw, only while no owner exists).
- `/admin/tenants/[id]/pilot`: weekly counts, no links to calls.
- `/admin/keys`: go-live checklist; one card per provider (Stripe, Twilio, Phonic, Google, Resend): write-only fields, "ends 1234 by email on date", Save, Test connection.
- `/admin/verify`: TOTP code gate. Enrolment is on `/account/security`.

## Sign-in
Password at `/auth/login`, then `private.is_platform_admin()`: admin row + aal2 + TOTP within 8 hours + token issued after the grant. Expired: redirect to `/admin/verify`; actions answer "Your admin session has ended. Check your code again." Granting or removing an admin and a lost phone are CLI only (docs/09-operations.md:60).

## Actions (src/modules/platform/actions.ts; all re-checked in SQL and audited)
createTenant, inviteFirstOwner, revokeFirstOwnerInvitation, setTenantStatus (stale check), saveProviderKey, testProviderKeys, connectAgent, repairConnection, refund moves (confirm first call, approve, close, release, reopen). Every read RPC writes a "viewed" audit row.

## Use cases in the docs (actor A)
- UC16 provision tenant and agent: partly (create, connect; Twilio routing and publish are manual).
- UC17 publish and roll back agent: no admin screen (the owner publishes; no rollback).
- UC18 incident recovery: partly (alerts, heartbeats, paused senders, Repair; no failed job or webhook view, no fallback control).
- SRS-14 "provision, suspend, publish and roll back": provision yes, suspend yes, publish no, roll back no.

## Gaps (nothing exists today)
1. Search, filter by status, sort the business list.
2. See a business's people (counts only, by design of the RPC).
3. Per-business billing: subscription, payment failed, minutes used. Refund queue across businesses.
4. Disconnect a phone number.
5. Read the audit log (the frame says "Everything you open here is recorded" but nothing shows it). `audit_log` already has an admin select policy.
6. Add or remove a platform admin; reset an admin's TOTP.
7. Failed webhooks and dead jobs view; `/api/health` is not shown.
8. Resume a paused text sender.
9. Archive or delete a business; export a business's data.
10. Approve overage: RPC `billing_approve_overage` exists with no screen.
11. Publish and roll back the receptionist from admin (UC17).
12. Edit a business's name or time zone after creation.
13. Support access ("work as its admin"), per-business parameters, provider choice, per-user permissions: platform spec, no code.
14. No error boundary under `/admin`.

## Tests today
e2e: admin, admin-keys, admin-pilot, admin-refund, admin-connect-agent. Unit: platform-*.test.ts. DB: 010, 012, 031, 032, 033, 042.

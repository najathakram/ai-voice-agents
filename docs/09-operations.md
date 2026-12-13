# Deployment and onboarding runbook
## Environments
Local: mock providers and test fixtures. Staging: separate Supabase, Stripe test mode, Phonic test project and test DID. Production: restricted accounts, backups, alerts, HTTPS, migrations and rollback. CI lint/typecheck/unit/integration/E2E; production promotion manual. Keep environment variables in secret manager (PHONIC_API_KEY, PHONIC_WEBHOOK_SECRET if supported, SUPABASE_URL/ANON_KEY/SERVICE_ROLE_KEY, STRIPE_SECRET_KEY/WEBHOOK_SECRET, calendar OAuth credentials, notification credentials). Verify actual variable naming in chosen app.
## Client onboarding
1. Sign managed-service agreement, recording/retention policy and plan; collect trade/services, service area, approved pricing, objection examples and staff calendars.
2. Create tenant and invite owner; provision Phonic agent and dedicated DID. For pilot use Phonic number if suitable; for production choose Twilio SIP and register number to agent per current docs.
3. Configure tools, webhook mapping, safe transfer destinations and failover. Connect calendar, set durations and buffers. Test direct DID before touching public number.
4. Carrier-specific forwarding: confirm busy/no-answer/unreachable, voicemail, call waiting, original caller ID, fees and rollback. Use 15–20 sec target if supported. Do not transfer to forwarding loop.
5. Run acceptance tests and obtain client approval. Activate forwarding during agreed window. Monitor first real calls and verify bookings/notifications.
6. Offboard: export authorized records, restore original routing and test, then disable agent/DID, revoke OAuth, apply retention policy and settle billing.
## Incidents
P0 cross-tenant leak, routing loop, false pricing/booking: disable affected feature safely, alert owner, preserve audit evidence, restore approved fallback. P1 webhook failures: retry/reconcile, surface data lag. Provider outage: use tested carrier/Twilio fallback where possible. Never guarantee automatic failover until tested. Publish incident and recovery notes.

## S6 hosting configuration
Instructions for the lead at hosting time. Nothing here is read by tests, and `supabase/config.jsonc` is not edited by the builders.

### Team invitations (B2)
- Invitation links: set `auth.email.otp_expiry` to `86400` (24 hours, the longest value we use; Supabase's passwordless guide says to avoid anything longer) in `supabase/config.jsonc` for local and in the hosted project. The invitation row itself lasts 7 days; an expired link is renewed from the "Send me a new link" button on the sign-in error page.
- Email templates: add under `auth.email.template` in `supabase/config.jsonc`, and paste the same HTML in the hosted Auth email templates:
  `"invite": { "subject": "You have been invited to oiee", "content_path": "./supabase/templates/invite.html" }` and
  `"magic_link": { "subject": "Your oiee sign-in link", "content_path": "./supabase/templates/magic_link.html" }`.
  The links are built from `{{ .RedirectTo }}` (the app sends `<APP_BASE_URL>/auth/confirm?next=/join&inv=<invitation id>`) plus `token_hash` and `type`, which the app's `/auth/confirm` route already verifies.
- Redirect allow-list: add `<APP_BASE_URL>/auth/confirm**` to `auth.additional_redirect_urls` locally (next to the two existing exact entries) and on hosted. If the address is not allowed Supabase falls back to the Site URL and the template link is wrong.
- Environment: set `APP_BASE_URL` (the public origin of this app, no trailing slash) in every hosted environment. Without it the app records "not configured" for each invitation send and tells the owner the email did not send. Local and test runs default to `http://localhost:3000`.
- Sending: the built-in Supabase mailer delivers only to team addresses (2 per hour). Real invitees need custom SMTP on the hosted project (owner money box 2) with a verified sender domain (SPF, DKIM). Release precondition for S6: on staging, an address outside the Supabase team receives an invitation and a sign-in link.
- Local mail: sent mail is caught by Mailpit (http://127.0.0.1:54324). The local `auth.rate_limit.email_sent` is 2 per hour in config.jsonc; raise it for a local run that sends many invitations.
- Per-address interval (leak guard): hosted Supabase Auth limits sign-in emails to one per address per 60 seconds (`auth.rate_limit` / "minimum interval per user", default 60 s). Only an address with an account is sent a sign-in link, so a Resend inside that interval would fail for it and work for a new address, which tells the owner which addresses have accounts. The app therefore keeps its Resend gap at 90 s (floor enforced in `invitation_send_target_service`), never shows a provider limit as a limit (it reads "The email did not send. Resend."), and gives the public "Send me a new link" 10 minutes between sends and 5 sends in total per invitation. Staging check item: on staging, press Resend twice for an address with an account and for a new address, 95 s apart; both must say "Email sent."; then confirm the provider's interval value matches 60 s and record what the 429 looks like in `docs/contracts/provider-contracts.md` section 17. If the interval is ever raised above 90 s, raise `RESEND_GAP_SECONDS` and the SQL floor with it.
- Templates: `magic_link.html` is the project-wide magic-link template, so any future sign-in link uses it too. Its wording is neutral (it says "sign in to oiee" and mentions an invitation only as something you may see afterwards), and its link shape is `{{ .RedirectTo }}&token_hash=...&type=email`, so any sender of a magic link must pass a `redirectTo` that already has a query string (the invitation path does: `/auth/confirm?next=%2Fjoin&inv=...`).

### Pause routing tick (B3)
- Route: `POST <APP_BASE_URL>/api/jobs/routing` with `Authorization: Bearer <JOB_RUNNER_SECRET>` (the same secret `process-inbox` uses; `GET` with `CRON_SECRET` also works). It answers counts only. Every minute: it takes each business's turn (a 30 second lease, so two ticks or a "Try again" never work on one business at once), reads the voice provider, changes it only where it differs from what the pause rows say (checked again just before the change), reads again and records what it saw. Suspended businesses are read and recorded only; the job never changes their provider, so suspension does not undo a pause that is already in place. Until S3/S8 build the provider lever the adapter answers "not connected", nothing is changed anywhere, and the screens say "Pause saved, not active yet".
- Trigger (Supabase `pg_cron` + `pg_net`, the mechanism the owner approved for P26; no new service). Run once in the hosted project's SQL editor, with the real values in place of the placeholders (the secret lives in Vault, never in this file or in Git):
  ```sql
  create extension if not exists pg_cron;
  create extension if not exists pg_net;
  select vault.create_secret('<JOB_RUNNER_SECRET>', 'job_runner_secret');   -- once
  select cron.schedule(
    'routing-tick', '* * * * *',
    $$ select net.http_post(
         url := '<APP_BASE_URL>/api/jobs/routing',
         headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'job_runner_secret')),
         timeout_milliseconds := 50000) $$);
  ```
  To stop it: `select cron.unschedule('routing-tick');`. If the P26 trigger already created the Vault secret, reuse its name.
- Check after enabling: `select status, return_message from cron.job_run_details order by start_time desc limit 5;` shows `succeeded`, and `select adapter_status, observed_at from receptionist_routing;` shows `not_connected` rows for active businesses with a recent `updated_at`.
- Never turn on a real provider adapter without owner approval: the first live apply changes how real callers are answered (CLAUDE.md). The S3 agent publish must never send `inbound_rollout` or the forward number; the routing adapter is the only writer of those fields.

### Platform admin and MFA (B4)
- Auth config: `supabase/config.jsonc` has `auth.mfa.totp.enroll_enabled` and `verify_enabled` set to `true` (local and CI; `phone` and `web_authn` stay off). Make the same change on the hosted project (Authentication, Multi-Factor; TOTP is free) before the first platform admin is made. Without it `/account/security` cannot enrol and `/admin/verify` cannot check a code. `tests/e2e/admin.spec.ts`, `tests/e2e/admin-pilot.spec.ts` and `tests/support/platform.ts` enrol and verify a real TOTP factor through Auth and skip nothing for it.
- Local mail limit for CI: `tests/e2e/admin.spec.ts` sends one invitation email on the desktop job (the new business's first owner, first attempt only) and `team.spec.ts` sends one per job. The local `auth.rate_limit.email_sent` stays at 2 per hour, which fits with no headroom; admin.spec's create test runs on the desktop job and on the first attempt only. Any more email in tests is a separate owner question.
- Making the first platform admin (operator step, staging and production). The person first signs in once, opens `/account/security`, and sets up the authenticator app. Then the operator grants the row from a trusted shell with the service key (never from the app): `select public.platform_admin_grant_service('<user id>');` through the service role (SQL editor runs as postgres and may call it directly). The function refuses a user with no verified TOTP factor, so the grant cannot come first. Nothing in the app grants or removes admins.
- What admin access means: the database treats a session as a platform admin only with the admin row, `aal2`, and a `totp` entry in the `amr` claim that is under 8 hours old. After 8 hours the console sends the admin back to `/admin/verify` for a new code. Hosted Supabase has a paid session time-box setting; we do not rely on it. A removed factor leaves an old `aal2` session valid for up to 8 hours.
- Lost phone: there is no self-service reset yet (LATER, an audited reset path). The operator removes the factor in the Supabase dashboard (Authentication, Users, the user, Factors) after confirming who the person is, and the person sets up a new app at `/account/security`.
- Every admin page view and change is written to `audit_log` with `actor_kind` `platform_admin`; a business owner sees the rows that name their business.


### Google Calendar sign-in (B8)
The owner sets this up once in Google Cloud before any business connects a calendar. Until all four values below are set, the scheduling settings page says "Google sign-in is not set up for this workspace." and offers no Connect button.
- Google Cloud project with the Google Calendar API turned on.
- OAuth consent screen (Google Auth Platform), user type External. Scopes, exactly these five and no others (lead ruling 2026-12-11, docs/contracts/provider-contracts.md section 19):
  - `openid`
  - `email` (Google may report it as `https://www.googleapis.com/auth/userinfo.email`; both count)
  - `https://www.googleapis.com/auth/calendar.freebusy`
  - `https://www.googleapis.com/auth/calendar.events.owned`
  - `https://www.googleapis.com/auth/calendar.calendars.readonly` (used once at connect to read the real id of the person's main calendar)
- Publishing status: while the app is in Testing, each calendar connection stops working 7 days after it is made, because calendar scopes remove Google's exemption (contracts section 7). Move to Production before a real business connects. Google's verification review for these scopes is NOT yet checked in our contracts; read Google's current verification page before publishing.
- OAuth client: type Web application. Authorized redirect URI exactly `<APP_BASE_URL>/api/integrations/google/callback` (the app never takes it from the request).
- Environment (secret manager, never Git): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TOKEN_ENCRYPTION_KEY` (32 random bytes, base64; it encrypts the stored Google keys, so keep it safe and never rotate it without a re-encryption plan), `APP_BASE_URL`.
- Check: an owner opens Settings, Scheduling, presses Connect for a person, allows all options on Google's screen, and comes back to "Connected as <their Google email>. Checked just now." A person who unticks an option sees "Google did not give access to your calendar. Connect again and allow all options." and nothing is saved.

### Platform billing alerts by email (Q15)
- Alerts for the platform admin (a payment that duplicates a subscription, a failed or proposed refund, an overage not billed, a stopped billing job, a lapsed subscription) have no in-app channel, so they are recorded as `billing_alerts` rows with `delivered_at` null. Every 15 minutes the billing job emails up to 20 such rows to one address and marks each delivered once Resend answers `sent`. The hourly reconcile job does the same after its sweep, because it is the one that raises `billing_job_stale`: a dead billing job can only be mailed from there.
- Environment: `PLATFORM_ALERT_EMAIL` (one address; optional), with `RESEND_API_KEY` and `EMAIL_FROM`. If any of the three is missing nothing is sent and the rows stay undelivered, so `undelivered_alerts` in the job answer stays above zero (a release check that refuses while it is above zero is planned; none exists yet). While rows are waiting, a missing setting counts as an error in the heartbeat; with no rows waiting it is quiet. A failed send leaves its row for the next run and shows as `platformEmail.failed` and an error in the heartbeat. A message the provider refuses is skipped and the next row is still sent; a rate limit, an outage or a missing key stops that run.
- The email holds the alert kind, the business id, the dedupe key (kind words, our ids, Stripe ids and times: no names, numbers or amounts) and the time. The row id is the Resend idempotency key, so a crash between sending and marking does not send twice for 24 hours, the life of Resend's key. The usage alerts (80 and 100 percent) are retried by their own job. The owner's other alerts (`payment_failed`, `billing_lapsed`, `refund_proposed`, `setup_fee_refunded`) are not emailed here: the billing job hands any that did not go out over again for 24 hours, and an older row is not sent and stays counted as undelivered. A kind both the owner and the platform admin are told (`refund_proposed`, `billing_lapsed`) has a second row, `platform_<kind>`, and that one is mailed here.
- If a business was charged twice (a duplicate subscription), cancel the second subscription in Stripe, not the first: the first is the one oiee holds, and canceling it tells the owner the plan is not active.
- Check on staging: set the three variables, make a `billing_attention` row (a second checkout paid for the same business), run the billing job, expect one email and `undelivered_alerts` back to its earlier value minus one; run it again and expect none.

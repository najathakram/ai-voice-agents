# Team, invitations, /join (S6 B2)
Entries describe the S6 branch (feat/s6). Trust the code.

| Path | What |
|---|---|
| supabase/migrations/20261212040200_team.sql | `invitations` (no token; no client grants; one open row per tenant+email; composite FKs). RPCs lock the tenants row first (L-017): `invitation_create`, `invitation_revoke`, `invitation_accept` (verified JWT email; reactivates a removed member with the invited role), `my_open_invitations`, `membership_set_role`, `membership_remove` (last-owner guard), `membership_restore` (2 min), `team_roster` (owner/manager; emails). Send gap floor 90 s, public path 5 sends total, suspended never mailed. Service only: `invitation_send_target_service`, `invitation_send_record_service`, `invitation_is_open_service` |
| supabase/tests/database/008_s6_team.test.sql | pgTAP: structure/grants, invite, roster, send claim/record, accept, reactivation, last owner, restore, platform branch, [X] cross-tenant |
| supabase/templates/{invite,magic_link}.html | Email templates; link is `{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=invite|email`. Config goes in docs/09-operations.md (S6 hosting configuration) |
| src/modules/team/model.ts | Pure: roles and role lines, Zod parsers for each RPC answer, `roleWithArticle` ("a staff member"), `sendStateText`, `teamMessage`, `soleOwnerId`, `normalizeEmail`, `inviteRedirectTo` |
| src/modules/team/{mailer,send}.ts | server-only. `InviteMailer` (new address: invite; existing: sign-in link, chosen from SQL, never from an error; seam `setInviteMailerForTests`); `sendInvitationEmail` claims, sends, records. A thrown mail call is unknown, never recorded (L-027). `appBaseUrl()` |
| src/modules/team/{queries,actions}.ts | `loadRoster`, `loadMyInvitations`, `invitationIsOpen`; actions `inviteMember`, `resendInvitation`, `cancelInvitation`, `changeMemberRole`, `removeMember`, `restoreMember`, `acceptInvitation` (sets active tenant), `requestNewLink` (public, no address input) |
| src/app/(app)/settings/(sections)/team/page.tsx, src/components/team/ | Team section (`team-screen.tsx`), `/join` list (`join-list.tsx`), expired-link offer (`new-link-offer.tsx`) |
| src/app/join/page.tsx | Sign-in required, no membership required |
| src/app/auth/{confirm/route,error/page}.tsx | confirm forwards a valid `inv` uuid on failure; error page offers a new link while the invitation is open |
| src/server/env.ts | `APP_BASE_URL` (optional URL) |
| tests | unit: team-model, team-send; support: tests/support/team.ts; integration: team.test.ts; e2e: team.spec.ts |
| Q61 /join redirect | src/modules/tenancy/context.ts, src/modules/team/model.ts | `requireMembership` with no active business: platform admin to /admin, else a live invitation (`hasLiveInvitation(loadMyInvitations())`) to /join, else the no-access page. /join never calls it, so no loop. Not done: offering the password page after Join. |
| Q61 Join load | src/components/team/join-list.tsx | After a successful Join the browser does a full load of `/` (`location.replace`): the action revalidates the layout and a fresh /join ("no open invitations") raced `router.replace`. |

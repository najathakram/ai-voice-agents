# Demo walk-through (staging)

Staging: https://oiee-staging.vercel.app. Everything below is invented (names, 555-01xx numbers, example.com emails). No recordings, no real calls, no real money.

## Load the demo business (once, then any time you want a fresh copy)

1. Open `supabase/demo/seed-demo.sql` and replace `REPLACE_WITH_OWNER_EMAIL` (top of the file) with the email you sign in with. The script stops with a clear error if that email is not a user.
2. From the repo root, with the CLI linked to the staging project:
   `corepack pnpm exec supabase db query --remote --yes --file supabase/demo/seed-demo.sql`
3. Run it again whenever you like. It resets only the business `demo-roofing` (Demo Roofing Co.): it keeps the business row and the append-only audit and consent history, replaces everything else, and uses times relative to now, so "today" is always today. No other business is touched, and it queues no email. One limit: after a live test call records a texting consent on this business, the script stops with an error and changes nothing, because consent history cannot be deleted.
4. Reload the app. You are now the owner of Demo Roofing. If you also belong to other businesses, use the business switcher in the header.

What it holds: hours (Mon-Fri 8-5, Sat 9-1), 6 published FAQs, 4 approved prices, a transfer number, 8 customers, 12 calls over 10 days with transcripts, 5 jobs, 6 visits (3 upcoming and confirmed, 3 past), customer notes, and alerts. Calendar mode is none, so no visit waits on Google.

## The walk

| Screen | Click | You should see |
|---|---|---|
| Today (`/`) | Open it first | Four calls waiting on you: a callback (Jordan), a new lead about a leak (Maya), a booking not confirmed (Casey), a transfer to check (Alicia). Each says why it is there. Today lists calls only. Open one and mark it done: it leaves the queue. |
| Calls (`/calls`) | Scan the list, filter by outcome | 12 calls, newest first, each with a one-line summary and an outcome badge. |
| Call detail | Click the Maya call | Summary, outcome, a "Why it is here" line for calls that need you, the full transcript turn by turn, the caller as a linked customer. The Luis call is in Spanish. No audio player (no recordings). |
| Customers (`/customers`) | Open Maya Testwell | Phone, address, her calls, her job (stage New, next step due today; overdue and due steps for all jobs show on this screen), a note. Add a note to see the timeline update. Use **Export** to download the customer CSV. |
| Appointments (`/appointments`) | Week view, then the agenda on a phone width | Three confirmed upcoming visits (tomorrow 10:00 for Priya, in 2 days 14:00 for Tom, in 3 days 9:00 for Maya). Weeks start on Sunday, so the completed and no-show visits from earlier days may sit in last week: step back one week to see them. Cancelled visits are not shown. **New visit** is at the top of the screen. Open a visit for its drawer; every button there is live, and which ones show depends on the visit. **Move to another time** shows while a held or booked visit is still ahead: pick a date, a free time, then Move here. **Cancel this visit** asks once more first. **Mark done** and **No show** replace Move once a booked visit's start time has passed, so no visit shows them right after loading: the first is tomorrow's, after 10:00 (reload the page then). Move, Mark done and No show can be taken back with Undo in the message (it stays about 8 seconds); Cancel cannot. |
| Settings (`/settings`) | Business, Team, Scheduling, Pause | Business name, time zone, voicemail number. Team shows you as owner (invite is available, sends email only if Resend is set). Scheduling lists Sam and Riley, the two visit types and the hours. Pause shows the receptionist as running. Call forwarding shows the steps once a number is connected (the demo line has no forwarding number, so expect the not-connected text). The receptionist screen (facts, prices, transfer number) is live (PR 92); the published facts and approved prices above appear there. |
| Alerts (bell, `/notifications`) | Open the bell | About ten alerts, one per call that needs you or new job, each stamped with the time of that call, newest first. Alert settings (`/settings/notifications`) show email and text choices; text needs Twilio. |
| Billing (`/billing`, owner only) | Open it | Test mode only. With no Stripe keys the page says keys are needed and checkout stays off. Nothing is charged. |
| Admin (`/admin`) | Sign in as the platform admin | Needs the 6-digit code from an authenticator app (enrol at `/account/security`, then `/admin/verify`). Businesses list shows Demo Roofing; open it for its status and pilot review. `/admin/keys` shows which provider keys are set and tests them. |

## Needs keys (for a live call and live sends)

None of these are in the seed. Add them in `/admin/keys` (or the Vercel environment) on staging only, test or trial accounts only:

| Provider | Needed for | What to add |
|---|---|---|
| Phonic | The voice agent answering a call | API key and webhook secret. Then connect it in Admin: open Demo Roofing under `/admin`, use "Phone and agent" (type the test number with a plus sign, Connect, confirm). That creates a holding agent in Phonic that tells callers the business cannot take the call, links the number and writes a private key into this business's own tools (their names end with the first 12 characters of the agent id). The seeded agent row is a placeholder and keeps its id. The seed refuses to run once the agent is connected (active); to reset anyway, set `v_reset_active_agent` to true at the top of `seed-demo.sql`, then connect again (the Phonic agent stays, and a later Connect finds it again by its name, writes the key into the business's tools again and gives it a new key). If a key stops working, use "Repair connection" on the same section. Then point the Twilio number at Phonic by hand and publish from the receptionist screen (Settings, Receptionist). |
| Twilio | A test phone number that forwards to the agent, caller and owner texts | Account SID, auth token, a test number, and a messaging service for texts (`TEXTS_LIVE` stays off until you approve). |
| Google | Calendar sync for visits | OAuth client id and secret, then connect a calendar in Settings. Until then calendar mode stays none. |
| Stripe (test mode) | Subscribe, portal, invoices | Test secret key (`sk_test_`) and webhook secret. Live keys are refused outside production. |
| Resend | Team invites and alert emails | API key and a verified sender. |

Until those are in, the dashboard walk above is complete; only a real call, a real text and a real checkout need keys.

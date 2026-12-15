# Current handoff
Updated 2026-12-15 (round 2 lead). Round 2: PR 112 (P51 follow-ups) merged 5f72ea4 and PR 113 (Q51 refund decision) merged 89459c5, migration 20261215090000 on staging; P58 trimmed follow-ups merged 70b3d42 (PR 114, migration 20261215100000 on staging); hunt round 2 running; Q58 false sentence fixed, B1 deferred to release sign-off. History before this: git log of this file and docs/history.

Status: main is the integration branch and home; work reaches it only through pull requests that pass CI (verify, guards, e2e desktop, e2e mobile) and an independent Opus review. Everything is FIXTURE-VERIFIED on synthetic data; nothing is live-verified.

Built and on main: calls, Today queue, customers, appointments and calendar, receptionist (knowledge, prices, voice tools), notifications, billing (Stripe test mode), team, settings, platform admin with the provider keys page (/admin/keys, H02), installable app, system run test (Q39), voice booking (Q45, PR 82, gated off) with parallel free/busy (Q45-F1, PR 84).

Waits for the owner:
- Q45: G1 drafts approved 2026-12-14; next G2 agent release on staging, G3 a staging test call, G4 Phonic checks U2 and U6.
- H01 provider keys: staging is up (Vercel project oiee-staging at oiee-staging.vercel.app, free Supabase oiee-staging-db via the Vercel integration, open sign-up off, job vault secrets set, owner is the first platform admin). Enter provider keys at /admin/keys next; live billing and forwarding only after sign-off.
- E01 acceptance; Q19 Phonic and Google test accounts; P13 skipped by the owner.
- Unattended runs: scheduled task oiee-next-task (23 */4 * * *, Auto mode); pause the old voice-agents-next-task.

Gap round (owner 2026-12-15: working end-to-end demo): rows P49-P59. Merged: P49 (PR 92), P52 (PR 94), P53 (PR 93), P54 and P56 (PR 91), P55 (PR 96), P57 (PR 97), P50 (PR 99), P59 part one (PR 103); staging has every migration up to 20261215040000. The synthetic business Demo Roofing is loaded on staging and was walked on 2026-12-14 (docs/demo-walk.md); nothing there is a live call. Publishing stays locked until P51 (PR 102, in progress) gives a tool credential; live transfer is off until a real test call (BLK-02). In review: P59 part one (PR 103). Next: P58 follow-ups. Do not save a Phonic key on staging before P51 is live: the demo seed names a made-up Phonic project that the reconcile job would ask about. After each merge with a migration, run `supabase db push --remote` for staging.

Find-and-fix loop (owner 2026-12-14): two hunters a round, findings are rows Q50 onwards, repeated until a round finds no blocker or major. Round 1: 26 findings (1 blocker, 12 major). The blocker, emergency calls that never alerted the owner, is fixed with Q52, Q53, Q57 and Q66 (PR 105, migration 20261215060000 on staging). The rest of round 1 except Q51, Q54, Q58 and Q60 is merged through PR 111 (migrations 050000 and 080000 on staging). Next: the connect follow-up before any Phonic key is saved, Q51, Q58 (deletion stays off), then hunt round 2. Q51 (refund check) has the owner's yes and can start: Q55, Q56 and Q59 are merged (PR 106, migration 20261215070000 on staging).

Not verified: any live Phonic, Twilio, Stripe or Google behaviour; a human release review.
Kept unmerged worktrees (not deleted, listed for the owner): product-build, agent-a1417b11473b9827a, p2, agent-ab4ef4dd7772efede, s2, audit-main, uxwalk.

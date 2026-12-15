# Current handoff
Updated 2026-12-15 (lead session 75b21ed7). History before this: git log of this file and docs/history.

Status: main is the integration branch and home; work reaches it only through pull requests that pass CI (verify, guards, e2e desktop, e2e mobile) and an independent Opus review. Everything is FIXTURE-VERIFIED on synthetic data; nothing is live-verified.

Built and on main: calls, Today queue, customers, appointments and calendar, receptionist (knowledge, prices, voice tools), notifications, billing (Stripe test mode), team, settings, platform admin with the provider keys page (/admin/keys, H02), installable app, system run test (Q39), voice booking (Q45, PR 82, gated off) with parallel free/busy (Q45-F1, PR 84).

Waits for the owner:
- Q45: G1 drafts approved 2026-12-14; next G2 agent release on staging, G3 a staging test call, G4 Phonic checks U2 and U6.
- H01 provider keys: staging is up (Vercel project oiee-staging at oiee-staging.vercel.app, free Supabase oiee-staging-db via the Vercel integration, 45 migrations pushed, open sign-up off, job vault secrets set, owner is the first platform admin). Enter provider keys at /admin/keys next; live billing and forwarding only after sign-off.
- E01 acceptance; Q19 Phonic and Google test accounts; P13 skipped by the owner.
- Unattended runs: scheduled task oiee-next-task (23 */4 * * *, Auto mode); pause the old voice-agents-next-task.

Gap report 2026-12-14 (claude.ai artifact "oiee gap report"): 5 launch gaps, biggest the agent screen over the finished knowledge and pricing backend (UC14), then agent publish, number mapping, forwarding page, transfer number. Not yet task rows.

Not verified: any live Phonic, Twilio, Stripe or Google behaviour; a human release review.
Kept unmerged worktrees (not deleted, listed for the owner): product-build, agent-a1417b11473b9827a, p2, agent-ab4ef4dd7772efede, s2, audit-main, uxwalk.
